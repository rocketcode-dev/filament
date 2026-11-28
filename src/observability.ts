/**
 * Collect request facts and policy timings under application observability
 * settings, then apply request-local restrictions before finalizers run.
 *
 * Collection considers all configured outcomes until the response status is
 * known. Header, cookie, and query permissions filter captured values; final
 * status settings prune fields before consumers see the completed observation.
 * RequestObserver owns this lifecycle, while RequestIdFactory supplies IDs.
 * Finalizers choose where observations go; this module performs no export.
 */
import { randomInt } from 'node:crypto';
import { STATUS_CODES } from 'node:http';
import { defaultObservability } from './observability-defaults.js';
import type { Response } from './response.js';
import type {
  ContextMeta,
  FrameworkMeta,
  NegativeObservability,
  NegativeObservabilityForStatus,
  ObservationFilters,
  ObservationPermissions,
  Observability,
  ObservabilityForStatus,
  ObservedInfo,
  ObservedRequestInfo,
  PolicyType,
  Request,
  ResponseEndStatus,
} from './types.js';

const observationFields = [
  'origin',
  'method',
  'path',
  'search',
  'statusCode',
  'trace',
  'statusText',
  'requestHeaders',
  'requestBody',
  'responseHeaders',
  'responseBody',
] as const;

type ObservationField = typeof observationFields[number];
type ObservationSettings = Record<ObservationField, boolean>;

function permits(
  name: string,
  policy: ObservationPermissions | undefined,
  headers: boolean,
  restricted = false,
): boolean {
  const permissions = Object.create(null) as Record<string, 'allow'|'deny'>;
  for (const [key, value] of Object.entries(policy?.permissions ?? {})) {
    permissions[headers ? key.toLowerCase() : key] = value;
  }
  const permission = Object.hasOwn(permissions, name)
    ? permissions[name]
    : policy?.default ?? (restricted ? 'allow' : 'deny');
  return permission === 'allow';
}

function filterHeaders(
  source: Record<string, string|string[]>,
  policy: ObservationFilters | undefined,
  restriction: ObservationFilters<'deny'> | undefined,
): Record<string, string|string[]> {
  const result: Record<string, string|string[]> = {};
  for (const [name, value] of Object.entries(source)) {
    const lower = name.toLowerCase();
    const cookie = lower === 'cookie' || lower === 'set-cookie';
    if (cookie) {
      // Cookie permissions are independent of the enclosing header permission.
      const allowed = (entry: string): boolean => {
        const pair = entry.trim();
        const equals = pair.indexOf('=');
        if (equals <= 0) return false;
        const cookieName = pair.slice(0, equals).trim();
        return permits(cookieName, policy?.cookies, false) &&
          permits(cookieName, restriction?.cookies, false, true);
      };
      const values = headerStrings(value);
      const filtered = lower === 'cookie'
        ? values.flatMap(entry => entry.split(';')).filter(allowed)
          .map(entry => entry.trim()).join('; ')
        : values.filter(entry => allowed(entry.split(';', 1)[0]));
      if (filtered.length) result[name] = filtered;
    } else if (
      permits(lower, policy?.headers, true) &&
      permits(lower, restriction?.headers, true, true)
    ) {
      result[name] = Array.isArray(value) ? [...value] : value;
    }
  }
  return result;
}

function headerStrings(value: string|string[]|undefined): string[] {
  return value === undefined ? [] : Array.isArray(value) ? value : [value];
}

const defaultSettings = defaultObservability().success as ObservationSettings;

function mergeSettings(
  base: ObservationSettings,
  override?: ObservabilityForStatus,
): ObservationSettings {
  return { ...base, ...override };
}

function statusSettings(
  observability: Observability,
  statusCode: number,
): ObservationSettings {
  const success = mergeSettings(defaultSettings, observability.success);
  const outcome = statusCode < 400
    ? success
    : observability.failure
      ? mergeSettings(success, observability.failure)
      : success;
  return mergeSettings(outcome, observability[statusCode]);
}

function maximumSettings(observability: Observability): ObservationSettings {
  const settings = observationFields.reduce((result, field) => {
    result[field] = false;
    return result;
  }, {} as ObservationSettings);

  const success = mergeSettings(defaultSettings, observability.success);
  const candidates = [success, mergeSettings(success, observability.failure)];
  for (const key of Object.keys(observability)) {
    if (/^\d+$/.test(key)) {
      candidates.push(statusSettings(observability, Number(key)));
    }
  }
  for (const candidate of candidates) {
    for (const field of observationFields) {
      settings[field] ||= candidate[field];
    }
  }
  return settings;
}

function negativeSettings(
  observability: NegativeObservability | undefined,
  statusCode: number,
): NegativeObservabilityForStatus {
  if (!observability) return {};
  const success = observability.success ?? {};
  const outcome = statusCode < 400
    ? success
    : { ...success, ...observability.failure };
  return { ...outcome, ...observability[statusCode] };
}

function makeServiceId(podName = process.env.POD_NAME): string {
  const podSuffix = podName?.match(/-[0-9a-z]{10}-([0-9a-z]{5})$/)?.[1];
  return podSuffix ?? randomInt(36 ** 5).toString(36).padStart(5, '0');
}

function formatRequestId(
  timestamp: number,
  sequence: number,
  serviceId: string,
) {
  const iso = new Date(timestamp).toISOString();
  const date = iso.slice(0, 10).replace(/-/g, '');
  const time = iso.slice(11, 19).replace(/:/g, '');
  const milliseconds = iso.slice(20, 23);
  return `${date}-${time}-${milliseconds}${sequence}-${serviceId}`;
}

/**
 * @internal Creates process-local, time-sortable request identifiers.
 */
export class RequestIdFactory {
  readonly serviceId: string;
  private lastTimestamp = -1;
  private sequence = 0;

  constructor(podName?: string) {
    this.serviceId = makeServiceId(podName);
  }

  create(timestamp = Date.now()): string {
    if (timestamp > this.lastTimestamp) {
      this.lastTimestamp = timestamp;
      this.sequence = 0;
    } else if (this.sequence < 9) {
      this.sequence += 1;
    } else {
      // Preserve uniqueness and ordering after all ten sequence slots for the
      // logical millisecond have been used.
      this.lastTimestamp += 1;
      this.sequence = 0;
    }
    return formatRequestId(this.lastTimestamp, this.sequence, this.serviceId);
  }
}

function policyName(handler: Function, fallback: string): string {
  return handler.name || fallback;
}

export function registeredPolicyName(
  handler: Function,
  type: Exclude<PolicyType, 'system'|'route'|'finalizer'>,
  index: number,
): string {
  return policyName(handler, `${type}[${index}]`);
}

export function routePolicyName(
  handler: Function,
  method: string,
  path: string,
): string {
  return policyName(handler, `${method} ${path}`);
}

function responseEndStatus(res: Response): ResponseEndStatus {
  if (res.committed) return 'committed';
  if (res.closed) return 'closed';
  if (res.headers.frozen) return 'headers';
  return 'open';
}

/**
 * @internal Owns collection and policy resolution for one request.
 */
export class RequestObserver<
  T extends FrameworkMeta,
  C extends ContextMeta,
> {
  readonly observed: ObservedInfo;
  private observability?: Observability;
  private maximum?: ObservationSettings;
  private fixedStatus?: number;
  private configured = false;
  private systemFinished = false;
  private stopped = false;
  private responseChunks: Buffer[] = [];

  constructor(
    private readonly req: Request<T, C>,
    requestIdFactory: RequestIdFactory,
    startTime: number,
  ) {
    this.observed = {
      requestId: requestIdFactory.create(startTime),
      startTime,
    };
    const context = req.context as ContextMeta;
    context.application ??= {};
    context.application.observed = this.observed;
  }

  get isConfigured(): boolean {
    return this.configured;
  }

  configure(
    observability: Observability | undefined,
    origin: Pick<
      ObservedRequestInfo, 'origin'|'peerAddress'|'originSource'
    >,
    search: string,
    res: Response,
  ): void {
    if (this.configured) return;
    this.configured = true;
    this.observability = defaultObservability(observability ?? {});
    if (!observability?.enabled || !this.collectionAllowed()) return;

    this.maximum = maximumSettings(observability);
    const settings = this.effectiveSettings();
    if (settings.origin) Object.assign(this.requestInfo(), origin);
    if (settings.method) this.requestInfo().method = this.req.method;
    if (settings.path) this.requestInfo().path = this.req.path;
    if (settings.search) {
      this.requestInfo().search = this.filteredSearch(search);
    }
    if (settings.requestHeaders) {
      this.requestInfo().headers = this.filteredHeaders(
        this.req.headers.headers, 'request',
      );
    }

    res.on('headers', () => this.responseHeadersSent(res));
    res.on('send', data => this.responseData(data, res));
    res.on('sendChunk', data => this.responseData(data, res));
    res.on('end', () => this.responseEnded(res));
  }

  captureRequestBody(body: Buffer): void {
    if (!this.canCollect() || !this.effectiveSettings().requestBody) return;
    this.requestInfo().body = body.toString();
  }

  finishSystem(res: Response): void {
    if (this.systemFinished) return;
    this.systemFinished = true;
    this.policyEnded('system', 'request', res);
  }

  policyEnded(type: PolicyType, name: string | undefined, res: Response): void {
    if (this.stopped || !this.canCollect()) return;
    const settings = this.effectiveSettings(this.fixedStatus);
    if (settings.trace) {
      (this.observed.trace ??= []).push({
        type,
        name,
        endTime: Date.now(),
        endStatus: responseEndStatus(res),
        mode: res.streaming ? 'streaming' : 'buffered',
      });
    }
    // The policy that commits a response may record its terminal state. No
    // later policy or response event is allowed to add information.
    if (res.committed) this.stopped = true;
  }

  /**
   * Resolve the final policy and prune before application finalizers consume.
   */
  prepareForFinalizers(res: Response): void {
    if (!this.observability?.enabled || !this.collectionAllowed()) {
      this.removeCollectedDetails();
      this.stopped = true;
      return;
    }
    const settings = this.effectiveSettings(res.statusCode);
    this.prune(settings);
    this.stopped = true;
  }

  private collectionAllowed(): boolean {
    return (this.req.context as ContextMeta).application
      ?.observability?.enabled !== false;
  }

  private canCollect(): boolean {
    if (!this.observability?.enabled || !this.collectionAllowed()) {
      if (!this.collectionAllowed()) {
        this.removeCollectedDetails();
        this.stopped = true;
      }
      return false;
    }
    return true;
  }

  private effectiveSettings(statusCode?: number): ObservationSettings {
    const positive = statusCode === undefined || !this.observability
      ? this.maximum ?? { ...defaultSettings }
      : statusSettings(this.observability, statusCode);
    const negative = statusCode === undefined
      ? {}
      : negativeSettings(
          (this.req.context as ContextMeta).application?.observability,
          statusCode,
        );
    return { ...positive, ...negative };
  }

  private filteredSearch(search: string): string {
    if (!search) return '';
    const policy = this.observability?.request?.search;
    const restriction = this.req.context.application?.observability
      ?.request?.search;
    // Decode names for permission checks, retaining the original wire format
    // and every allowed occurrence, including repeated and empty values.
    const entries = search.replace(/^\?/, '').split('&').filter(entry => {
      const name = new URLSearchParams(entry).keys().next().value;
      return name !== undefined && permits(name, policy, false) &&
        permits(name, restriction, false, true);
    });
    return entries.length ? `?${entries.join('&')}` : '';
  }

  private filteredHeaders(
    source: Record<string, string|string[]>,
    direction: 'request'|'response',
  ): Record<string, string|string[]> {
    return filterHeaders(
      source,
      this.observability?.[direction],
      this.req.context.application?.observability?.[direction],
    );
  }

  private requestInfo() {
    return this.observed.requestInfo ??= {};
  }

  private responseInfo() {
    return this.observed.responseInfo ??= {};
  }

  private responseHeadersSent(res: Response): void {
    if (this.stopped || !this.canCollect()) return;
    this.fixedStatus = res.statusCode;
    const settings = this.effectiveSettings(this.fixedStatus);
    const info = this.responseInfo();
    if (settings.statusCode) info.statusCode = res.statusCode;
    if (settings.statusText) info.statusText = STATUS_CODES[res.statusCode] ?? '';
    if (settings.responseHeaders) {
      info.headers = this.filteredHeaders(res.headers.headers, 'response');
    }
    if (settings.responseBody && !res.streaming) {
      info.body = this.req.method === 'HEAD' ? '' : res.body?.toString() ?? '';
    }
    this.prune(settings);
  }

  private responseData(data: Buffer, res: Response): void {
    if (this.req.method === 'HEAD') return;
    if (this.stopped || !this.canCollect()) return;
    const settings = this.effectiveSettings(this.fixedStatus);
    if (!settings.responseBody || res.streaming) return;
    this.responseChunks.push(Buffer.from(data));
  }

  private responseEnded(res: Response): void {
    if (this.stopped || !this.canCollect()) return;
    const settings = this.effectiveSettings(this.fixedStatus);
    if (!settings.responseBody || res.streaming) return;
    this.responseInfo().body = Buffer.concat(this.responseChunks).toString();
  }

  private prune(settings: ObservationSettings): void {
    const request = this.observed.requestInfo;
    if (request) {
      if (!settings.origin) {
        delete request.origin;
        delete request.peerAddress;
        delete request.originSource;
      }
      if (!settings.method) delete request.method;
      if (!settings.path) delete request.path;
      if (!settings.search) delete request.search;
      else if (request.search) {
        request.search = this.filteredSearch(request.search);
      }
      if (!settings.requestHeaders) delete request.headers;
      else if (request.headers) {
        request.headers = this.filteredHeaders(request.headers, 'request');
      }
      if (!settings.requestBody) delete request.body;
      if (!Object.keys(request).length) delete this.observed.requestInfo;
    }

    const response = this.observed.responseInfo;
    if (response) {
      if (!settings.statusCode) delete response.statusCode;
      if (!settings.statusText) delete response.statusText;
      if (!settings.responseHeaders) delete response.headers;
      else if (response.headers) {
        response.headers = this.filteredHeaders(response.headers, 'response');
      }
      if (!settings.responseBody) delete response.body;
      if (!Object.keys(response).length) delete this.observed.responseInfo;
    }
    if (!settings.trace) delete this.observed.trace;
    if (!settings.responseBody) this.responseChunks.length = 0;
  }

  private removeCollectedDetails(): void {
    delete this.observed.requestInfo;
    delete this.observed.responseInfo;
    delete this.observed.trace;
  }
}
