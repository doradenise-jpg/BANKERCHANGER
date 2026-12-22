import jwt from 'jsonwebtoken';
import { getEnv } from '../config/env';

export type JwtSecretType = 'access' | 'refresh' | 'temp_2fa' | 'temp_mfa' | 'password_reset' | 'default';

function envPrimary(env: ReturnType<typeof getEnv>, type: JwtSecretType): string {
  switch (type) {
    case 'access':
      return env.JWT_ACCESS_SECRET || env.JWT_SECRET;
    case 'refresh':
      return env.JWT_REFRESH_SECRET || env.JWT_SECRET;
    case 'temp_2fa':
      return env.JWT_TEMP_SECRET || env.JWT_SECRET;
    case 'temp_mfa':
      return env.JWT_SECRET;
    case 'password_reset':
      return env.JWT_RESET_SECRET || env.JWT_SECRET;
    default:
      return env.JWT_SECRET;
  }
}

function envSecondaries(env: ReturnType<typeof getEnv>, type: JwtSecretType): string[] {
  let specific: string | undefined;
  switch (type) {
    case 'access':
      specific = env.JWT_ACCESS_SECRET_SECONDARY;
      break;
    case 'refresh':
      specific = env.JWT_REFRESH_SECRET_SECONDARY;
      break;
    case 'temp_2fa':
      specific = env.JWT_TEMP_SECRET_SECONDARY;
      break;
    case 'temp_mfa':
      specific = undefined;
      break;
    case 'password_reset':
      specific = env.JWT_RESET_SECRET_SECONDARY;
      break;
  }
  return [...new Set([specific, env.JWT_SECRET_SECONDARY].filter((secret): secret is string => !!secret))];
}

export function jwtSigningSecret(type: JwtSecretType = 'default'): string {
  return envPrimary(getEnv(), type);
}

export function jwtVerificationSecrets(type: JwtSecretType = 'default'): string[] {
  const env = getEnv();
  return [...new Set([envPrimary(env, type), ...envSecondaries(env, type)])];
}

export function verifyJwtWithSecrets(
  token: string,
  type: JwtSecretType = 'default',
  options?: jwt.VerifyOptions,
): jwt.JwtPayload {
  let lastError: unknown;
  for (const secret of jwtVerificationSecrets(type)) {
    try {
      return jwt.verify(token, secret, options) as jwt.JwtPayload;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}
