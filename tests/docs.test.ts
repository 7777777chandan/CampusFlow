import { expect, it } from 'vitest';
import { API_PREFIX, routers } from '../src/app.js';
import { operations } from '../src/docs/openapi.js';
import { raw } from './helpers.js';

it('documents exactly the routes that exist', () => {
  const actual = routers.flatMap(([prefix, router]) =>
    router.stack.flatMap(({ route }) => {
      if (!route) return []; // middleware, not a route
      const methods = new Set(route.stack.map((layer) => layer.method.toUpperCase()));
      const path = (prefix + route.path).replace(/\/$/, '').replace(/:(\w+)/g, '{$1}');
      return [...methods].map((method) => `${method} ${path}`);
    }),
  );
  expect(Object.keys(operations).sort()).toEqual(actual.sort());
});

it('serves the OpenAPI document and Swagger UI', async () => {
  const res = await raw().get('/openapi.json');
  expect(res.status).toBe(200);
  const list = res.body.paths[`${API_PREFIX}/events`].get;
  expect(list.parameters.map((p: { name: string }) => p.name)).toContain('category');
  expect((await raw().get('/docs/')).status).toBe(200);
});
