import type { NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from 'nestjs-pino';
import { requestIdMiddleware } from './common/request-id.js';

const JSON_BODY_LIMIT = '1mb';

/** Setup shared by the server and the test apps. The app must be created with `bodyParser: false`. */
export function configureApp(app: NestExpressApplication): void {
  app.useLogger(app.get(Logger));
  // Before the body parser, so a rejected body still gets a request id.
  app.use(requestIdMiddleware);
  app.useBodyParser('json', { limit: JSON_BODY_LIMIT });
  app.enableShutdownHooks();
}
