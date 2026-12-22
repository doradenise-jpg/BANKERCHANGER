jest.mock('../../src/config/env', () => ({
  getEnv: jest.fn(() => ({
    JWT_SECRET: 'primary-secret',
    JWT_SECRET_SECONDARY: 'secondary-secret',
  })),
}));

import jwt from 'jsonwebtoken';
import { verifyJwtWithSecrets } from '../../src/services/jwt-secrets.service';

describe('JWT secret rotation', () => {
  it('verifies tokens signed with the primary secret', () => {
    const token = jwt.sign({ sub: 'user-1', type: 'access' }, 'primary-secret');

    expect(verifyJwtWithSecrets(token, 'access').sub).toBe('user-1');
  });

  it('verifies tokens signed with the secondary secret', () => {
    const token = jwt.sign({ sub: 'user-1', type: 'access' }, 'secondary-secret');

    expect(verifyJwtWithSecrets(token, 'access').sub).toBe('user-1');
  });

  it('rejects tokens signed with an unknown secret', () => {
    const token = jwt.sign({ sub: 'user-1', type: 'access' }, 'unknown-secret');

    expect(() => verifyJwtWithSecrets(token, 'access')).toThrow();
  });
});
