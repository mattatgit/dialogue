const fs = require('node:fs/promises');
const path = require('node:path');

const styleRequest = /\b(?:Dialogue(?:['’]s)?\s+(?:(?:app|own|V2)\s+)*(?:style|look|design system|buttons|components|typography|colou?rs)|(?:same (?:style|look) as|styled? (?:like|after)|match (?:the style of )?|use (?:the )?(?:style|design system) (?:of|from))\s+(?:the )?Dialogue\b)/i;

const examples = [
  'fonts/InterTight-Latin.woff2', 'fonts/InterTight-OFL.txt',
  'design-v2/projects.svg', 'design-v2/settings.svg', 'design-v2/more.svg',
  'design-v2/share-chevron.svg', 'design-v2/send.svg', 'dialogue-style/controls.html'
];

async function dialogueStyle(feedback, requestDirectory) {
  if (!styleRequest.test(feedback)) return '';
  const directory = path.join(requestDirectory, 'dialogue-style');
  await fs.mkdir(directory, { mode: 0o700, recursive: true });
  await Promise.all(examples.map(async file => {
    const destination = path.join(directory, path.basename(file));
    await fs.copyFile(path.join(__dirname, '..', 'assets', file), destination, require('node:fs').constants.COPYFILE_EXCL);
    await fs.chmod(destination, 0o400);
  }));
  return [
    'The designer explicitly requested Dialogue’s style. Use this curated Dialogue V2 reference for the requested elements.',
    'Typography: Inter Tight with system sans-serif fallback; 14px/20px body, 16px/24px section heading at weight 600, 12px/16px control text at weight 500.',
    'Palette: #171717 ink, #6B6B6B secondary text, white surfaces, #F8F8F8 quiet fields/canvas, #EBEBEB hover and dividers, #138ED5 annotation blue, #EEF8FC Dialogue message fill. Use a quiet neutral resting state for secondary controls.',
    'Read controls.html in the supplied reference folder for runnable patterns for primary, text and icon actions, the selected tool treatment and a Settings field.',
    'Example controls: dark primary button with white text, 32px high, 8px radius, 16px horizontal padding; text action at 32px height with transparent rest, #EBEBEB hover and equivalent keyboard focus feedback; settings text input at 48px height, 12px radius and 16px horizontal padding on #F8F8F8, with a caret on focus. Use real interactive controls with disabled, pressed and focus states.',
    'Icon buttons use a consistent square hit area with aligned 16px icons, preserving their aspect ratios. Compact menu rows are left-aligned with 6px corner radii and a subtle hover fill. Do not use oversized tinted icon tiles unless requested.',
    `The licensed font and selected original Dialogue SVG icons are staged as read-only references under ${JSON.stringify(directory)}. Copy only the requested assets into browser output, keeping the font licence with the font.`,
    'Dialogue V2 Figma reference: https://www.figma.com/design/YXlBjYhWIS1sfu8cffH5un/Dialogue?node-id=389-5246. The supplied style reference is sufficient when this link is unavailable. Preserve the prototype’s intended layout and interactions.'
  ].join('\n');
}

module.exports = { dialogueStyle };
