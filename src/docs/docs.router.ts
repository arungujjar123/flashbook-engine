import { Router } from 'express';
import swaggerUi from 'swagger-ui-express';
import { buildOpenApiSpec } from './openapi';

const spec = buildOpenApiSpec();

/** GET /openapi.json (the spec) and /docs (Swagger UI), both public. */
export const docsRouter = Router();

docsRouter.get('/openapi.json', (_req, res) => {
  res.json(spec);
});

docsRouter.use(
  '/docs',
  swaggerUi.serve,
  swaggerUi.setup(spec, {
    customSiteTitle: 'FlashBook Engine API',
    swaggerOptions: { persistAuthorization: true, displayRequestDuration: true },
  }),
);
