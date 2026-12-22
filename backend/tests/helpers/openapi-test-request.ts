import supertest from 'supertest';
import Ajv, { type AnySchema, type ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';

type OpenApiResponse = {
  content?: Record<string, { schema?: unknown }>;
};

type OpenApiOperation = {
  responses?: Record<string, OpenApiResponse>;
};

type OpenApiDocument = {
  components?: Record<string, unknown>;
  paths: Record<string, Record<string, OpenApiOperation>>;
};

type ResponseLike = {
  status: number;
  type?: string;
  body: unknown;
  text?: string;
};

type ThenMethod = (
  onFulfilled?: ((response: ResponseLike) => unknown) | null,
  onRejected?: ((reason: unknown) => unknown) | null
) => unknown;

const specPath = path.resolve(__dirname, '../../openapi.yaml');
const spec = parse(readFileSync(specPath, 'utf8')) as OpenApiDocument;
const specId = 'https://bankerchanger.test/openapi.yaml';
const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);
ajv.addSchema({ components: spec.components }, specId);

const validators = new WeakMap<object, ValidateFunction>();
const requestMethods = new Set(['delete', 'get', 'head', 'options', 'patch', 'post', 'put']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function qualifyReferences(schema: unknown): unknown {
  if (Array.isArray(schema)) {
    return schema.map(qualifyReferences);
  }
  if (!isRecord(schema)) {
    return schema;
  }

  return Object.fromEntries(
    Object.entries(schema).map(([key, value]) => [
      key,
      key === '$ref' && typeof value === 'string' && value.startsWith('#/')
        ? `${specId}${value}`
        : qualifyReferences(value),
    ])
  );
}

function getValidator(schema: unknown): ValidateFunction {
  if (!isRecord(schema)) {
    throw new Error('OpenAPI response schema must be an object');
  }

  let validator = validators.get(schema);
  if (!validator) {
    validator = ajv.compile(qualifyReferences(schema) as AnySchema);
    validators.set(schema, validator);
  }
  return validator;
}

function normalizePath(pathname: string): string {
  const pathOnly = pathname.startsWith('/')
    ? pathname.split(/[?#]/, 1)[0]
    : new URL(pathname, 'http://localhost').pathname;
  return pathOnly.length > 1 ? pathOnly.replace(/\/+$/, '') : pathOnly;
}

function matchesPath(template: string, pathname: string): boolean {
  const templateParts = normalizePath(template).split('/');
  const pathParts = normalizePath(pathname).split('/');
  return templateParts.length === pathParts.length && templateParts.every(
    (part, index) => /^\{[^/]+\}$/.test(part) || part === pathParts[index]
  );
}

function findOperation(method: string, pathname: string): OpenApiOperation | undefined {
  const normalizedPath = normalizePath(pathname);
  const candidates = [
    normalizedPath,
    normalizedPath.replace(/^\/api\/v\d+(?=\/|$)/, '/api'),
    normalizedPath.replace(/^\/api\/v\d+(?=\/|$)/, ''),
  ];

  for (const candidate of candidates) {
    for (const [template, operations] of Object.entries(spec.paths)) {
      if (matchesPath(template, candidate)) {
        return operations[method.toLowerCase()];
      }
    }
  }
  return undefined;
}

function validateResponse(
  method: string,
  pathname: string,
  response: ResponseLike
): void {
  const operation = findOperation(method, pathname);
  const responseDefinition = operation?.responses?.[String(response.status)];
  const content = responseDefinition?.content;
  if (!content) {
    return;
  }

  const responseType = response.type?.split(';', 1)[0].trim();
  const documentedMediaTypes = Object.entries(content)
    .filter(([, definition]) => definition.schema)
    .map(([mediaType]) => mediaType);
  const mediaType = responseType
    ? documentedMediaTypes.find((documentedType) => documentedType === responseType)
    : documentedMediaTypes.includes('application/json')
      ? 'application/json'
      : documentedMediaTypes.length === 1
        ? documentedMediaTypes[0]
        : undefined;
  if (responseType && documentedMediaTypes.length > 0 && !mediaType) {
    throw new Error(
      `OpenAPI response content type mismatch for ${method.toUpperCase()} ${pathname} ` +
        `(${response.status}): received ${responseType}`
    );
  }
  const schema = mediaType ? content[mediaType]?.schema : undefined;
  if (!schema) {
    return;
  }

  const body = mediaType?.includes('json')
    ? response.body
    : response.text ?? response.body;
  const validator = getValidator(schema);
  if (!validator(body)) {
    const details = (validator.errors ?? [])
      .map((error) => `${error.instancePath || '/'} ${error.message ?? error.keyword}`)
      .join('; ');
    throw new Error(
      `OpenAPI response schema mismatch for ${method.toUpperCase()} ${pathname} ` +
        `(${response.status}): ${details}`
    );
  }
}

function instrumentTest<T extends object>(test: T, method: string, pathname: string): T {
  const proxy = new Proxy(test, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (property === 'then' && typeof value === 'function') {
        return (
          onFulfilled?: ((response: ResponseLike) => unknown) | null,
          onRejected?: ((reason: unknown) => unknown) | null
        ) => {
          const then = value as ThenMethod;
          const responsePromise = new Promise<ResponseLike>((resolve, reject) => {
            then.call(
              target,
              (response) => {
                try {
                  validateResponse(method, pathname, response);
                  resolve(response);
                } catch (error) {
                  reject(error);
                }
              },
              reject
            );
          });
          return responsePromise.then(
            (response) => (onFulfilled ? onFulfilled(response) : response),
            (reason) => {
              if (onRejected) {
                return onRejected(reason);
              }
              throw reason;
            }
          );
        };
      }

      if (typeof value !== 'function') {
        return value;
      }

      return (...args: unknown[]) => {
        const result: unknown = Reflect.apply(value, target, args);
        return result === target ? proxy : result;
      };
    },
  });
  return proxy;
}

const request: typeof supertest = ((...args: Parameters<typeof supertest>) => {
  const client = supertest(...args);
  return new Proxy(client, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (
        typeof property !== 'string' ||
        !requestMethods.has(property) ||
        typeof value !== 'function'
      ) {
        return typeof value === 'function' ? value.bind(target) : value;
      }

      return (pathname: string, ...args: unknown[]) => {
        const test = Reflect.apply(value, target, [pathname, ...args]) as object;
        return instrumentTest(test, property, pathname);
      };
    },
  }) as ReturnType<typeof supertest>;
}) as typeof supertest;

export default request;
