import { AsyncLocalStorage } from "node:async_hooks";
import type { Logger } from "pino";
import logger from "./logger";

export interface RequestContext {
  requestId: string;
  companyUuid?: string;
  logger: Logger;
  /** Request-scoped memoization for document-type catalog reads. */
  documentTypeCatalogCache?: Map<string, Promise<unknown>>;
}

export const requestContext = new AsyncLocalStorage<RequestContext>();

export function getRequestLogger(): Logger {
  return requestContext.getStore()?.logger ?? logger;
}
