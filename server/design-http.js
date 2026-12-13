const path = require('node:path');
const fs = require('node:fs/promises');
const { CatalogError } = require('./catalog.js');
const { projectName } = require('./local-design.js');
function designHttp(design, { sendJson, readJson, identity, headersFor }) {
  return async (req, res, url) => {
    const p = url.pathname,
      who = identity();
    const json = (value, status = 200) => {
      sendJson(res, status, value);
      return true;
    };
    const body = () => readJson(req, 6 * 1024 * 1024);
    if (p === '/api/design/projects') {
      if (req.method === 'GET')
        return json({
          ...(process.env.DIALOGUE_PILOT_NAME && { workspace: { name:process.env.DIALOGUE_PILOT_NAME,
            shared:Number(process.env.DIALOGUE_PILOT_MEMBERS)>1,role:process.env.DIALOGUE_PILOT_ROLE } }),
          projects: (await design.catalog.snapshot()).builds
            .filter((b) => b.localDesign && !b.deleted && b.team === who.workspace.id)
            .map((b) => design.view(b, who))
        });
      if (req.method === 'POST') {
        const b = await design.create(who, await body());
        return json({ project: design.view(b, who) }, 201);
      }
    }
    const m =
      /^\/api\/design\/projects\/(build-[a-f0-9-]{36})(?:\/(conversation|requests|retry|stop|admit|duplicate|restore|preview|rename|delete|thumbnail|attachment|image)(?:\/([a-f0-9-]{36})(?:\/(\d+))?)?)?$/.exec(
        p
      );
    if (!m) return false;
    const [, id, op, revision, index] = m;
    const b = await design.record(id, who, req.method !== 'GET' && op !== 'duplicate');
    if (req.method === 'GET') {
      if (!op) {
        if (b.owner === who.user.id) await design.recoverOwnerDraft(b);
        return json({ project: design.view(await design.record(id, who), who) });
      }
      if (op === 'conversation') return json({ requests: await design.conversation(b) });
      if (op === 'attachment' || op === 'image') {
        const file = await design.requests.attachment(b.workspaceId, revision, Number(index));
        if (op === 'image') {
          const b = file.bytes;
          const mime = b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
            ? 'image/png'
            : b[0] === 255 && b[1] === 216 && b[2] === 255
              ? 'image/jpeg'
              : b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP'
                ? 'image/webp'
                : null;
          if (!mime) throw new CatalogError(415, 'This attachment has no inline image preview.');
          res.writeHead(200, {
            'Content-Type': mime,
            'Cache-Control': 'private, no-store',
            'Content-Security-Policy': "sandbox; default-src 'none'",
            'X-Content-Type-Options': 'nosniff'
          });
          res.end(b);
          return true;
        }
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(file.name),
          'Cache-Control': 'no-store'
        });
        res.end(file.bytes);
        return true;
      }
      const chosen = (b.owner === who.user.id && revision) || b.latest;
      if (revision && revision !== chosen)
        throw new CatalogError(403, 'Only the current verified preview is available.');
      const rev = b.history.find((r) => r.id === chosen);
      if (op === 'thumbnail' && rev?.state === 'verified') {
        const bytes = await fs.readFile(
          path.join(design.data, 'browser-revisions', id, rev.id, 'thumbnail.png')
        );
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, no-store' });
        res.end(bytes);
        return true;
      }
      if (op === 'preview') {
        const granted = design.grant(b, rev, who, headersFor(req));
        if (granted) return json({ url: granted, revision: rev.id, fixedViewport: rev.fixedViewport || null });
        // Only the owner may run a managed-only revision. Keep historical
        // and teammate viewing completely independent of agent/runner startup.
        if (
          !revision &&
          b.owner === who.user.id &&
          rev?.state === 'verified' &&
          !rev.browserOutput &&
          design.workers.mac.admitted(design.origin(id))
        ) {
          if (design.requests.active.has(b.workspaceId) && !design.canKeepManagedPreview())
            return json({ url: null, hold: rev.id, message: 'The live preview will resume after this edit.' });
          const { repo } = await design.engine(b);
          const frozen = await repo.ensureWorkspace(rev.sha);
          const previous = design.managed.get(id);
          if (previous && previous !== frozen.id) await design.live.close(previous);
          design.managed.set(id, frozen.id);
          const release = await design.live.open(
            frozen.id,
            {
              slug: id,
              ref: rev.sha,
              dir: frozen.dir,
              repo,
              isDefault: false,
              readOnly: true,
              captureThumbnail: false, // Its immutable checkpoint already has the verified thumbnail.
              head: async () => rev.sha
            },
            () => {}
          );
          try {
            const entry = design.live.entries.get(frozen.id);
            await entry.runner?.starting;
            if (entry.runner?.state !== 'ready')
              throw new CatalogError(409, 'The live preview could not start.');
            const key = 'owner-managed:' + id + ':' + rev.id + ':' + who.session.hash;
            design.proxy.register(key, () => {
              if (
                !design.accounts.db
                  .prepare('SELECT 1 FROM sessions WHERE hash=? AND expires_at>?')
                  .get(who.session.hash, design.accounts.clock()) ||
                !design.accounts.member(who.user.id) ||
                design.catalog.data.builds.find(
                  (row) => row.id === id && !row.deleted && row.owner === who.user.id
                )?.latest !== rev.id
              )
                return {
                  kind: 'failed',
                  status: 403,
                  title: 'Preview closed',
                  message: 'Reopen the project.'
                };
              return design.live.resolve(entry);
            });
            return json({
              url: design.proxy.urlFor(key, { headers: headersFor(req) }).replace(/\/$/, '') + rev.entry,
              revision: rev.id,
              fixedViewport: rev.fixedViewport || null,
              managed: true
            });
          } finally {
            // A visible owner editor renews this short lease. Closing the tab
            // or crashing the webview naturally releases the private server.
            const expiry = setTimeout(release, 30000);
            expiry.unref();
          }
        }
        return json({
          url: null,
          message:
            rev?.state === 'verified'
              ? 'Passive viewing is unavailable for this managed project.'
              : rev
                ? 'This checkpoint has no verified preview.'
                : 'The preview will appear after the first verified change.'
        });
      }
    }
    if (req.method === 'POST') {
      if (op === 'stop') {
        await design.requests.stop(b.workspaceId, 'Stopped by the project owner', url.searchParams.get('request'));
        return json({ stopped: true });
      }
      if (op === 'duplicate')
        return json(
          { project: design.view(await design.create(who, { name: b.name + ' copy' }, b), who) },
          201
        );
      design.idle(b);
      return design.exclusive(b.id, async () => {
        if (op === 'admit') {
          if (!design.workers.mac.admitted(design.origin(id)))
            design.workers.mac.admitLocalOrigin(design.origin(id), b.seedRevision);
        } else if (op === 'rename')
          await design.catalog.patchBuild(id, { name: projectName((await body()).name) });
        else if (op === 'delete') {
          if (design.managed.has(id)) {
            await design.live.close(design.managed.get(id));
            design.managed.delete(id);
          }
          await design.catalog.patchBuild(id, { deleted: true });
        } else if (op === 'retry') {
          const old = design.requests
            .list(b.workspaceId)
            .find((r) => r.id === revision && r.status === 'failed');
          if (!old) throw new CatalogError(409, 'This request cannot be retried.');
          const attachments = await Promise.all(
            old.attachments.map(async (f, i) => ({
              name: f.name,
              data: (await design.requests.attachment(b.workspaceId, old.id, i)).bytes.toString('base64')
            }))
          );
          return json(
            {
              request: await design.startEdit(b, who, {
                feedback: old.feedback,
                intent: old.intent,
                figmaUrl: old.figmaUrl,
                anchor: old.anchor,
                canvasViewport: old.canvasViewport,
                attachments
              })
            },
            202
          );
        } else if (op === 'requests')
          return json({ request: await design.startEdit(b, who, await body()) }, 202);
        else if (op === 'restore') return json({ checkpoint: await design.restore(b, revision, (await body()).canvasViewport) });
        else throw new CatalogError(404, 'Unknown project action.');
        return json({ ok: true });
      });
    }
    throw new CatalogError(404, 'Unknown project action.');
  };
}
module.exports = { designHttp };
