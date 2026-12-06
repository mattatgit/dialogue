const { AccountError } = require('./accounts');

async function registration(config, user, credentials, recoveryKey = false) {
  const { generateRegistrationOptions } = await import('@simplewebauthn/server');
  return generateRegistrationOptions({
    rpName: 'Dialogue', rpID: config.rpID, userID: Buffer.from(user.id),
    userName: user.username, userDisplayName: user.name, supportedAlgorithmIDs: [-7, -257],
    authenticatorSelection: {
      residentKey: 'required', userVerification: 'required',
      ...(recoveryKey ? { authenticatorAttachment: 'cross-platform' } : {})
    },
    excludeCredentials: credentials.map(({id}) => ({id}))
  });
}

async function verifyRegistration(config, challenge, response) {
  const { verifyRegistrationResponse } = await import('@simplewebauthn/server');
  try {
    const result = await verifyRegistrationResponse({
      response, expectedChallenge: challenge, expectedOrigin: config.origin,
      expectedRPID: config.rpID, requireUserVerification: true, supportedAlgorithmIDs: [-7, -257]
    });
    if (result.verified) return result.registrationInfo;
  } catch {}
  throw new AccountError(400, 'The passkey could not be verified. Please try again.');
}

async function authentication(config) {
  const { generateAuthenticationOptions } = await import('@simplewebauthn/server');
  return generateAuthenticationOptions({ rpID: config.rpID, userVerification: 'required' });
}

async function verifyAuthentication(config, challenge, response, key) {
  const { verifyAuthenticationResponse } = await import('@simplewebauthn/server');
  try {
    const result = await verifyAuthenticationResponse({
      response, expectedChallenge: challenge, expectedOrigin: config.origin,
      expectedRPID: config.rpID, requireUserVerification: true,
      credential: { id: key.id, publicKey: new Uint8Array(key.public_key), counter: key.counter, transports: JSON.parse(key.transports) }
    });
    if (result.verified) return result.authenticationInfo;
  } catch {}
  throw new AccountError(400, 'This passkey could not sign in.');
}

module.exports = { registration, verifyRegistration, authentication, verifyAuthentication };
