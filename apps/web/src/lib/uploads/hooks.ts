import 'server-only';

import {
  detectMediaFamily,
  objectKeySchema,
  ROLE_EXTENSIONS,
  uploadMetadataSchema,
} from '@studio/contracts';
import {
  findUploadByKey,
  finishUpload,
  registerUpload,
  removeUpload,
  type StudioDatabase,
  type UploadRejection,
  UploadRejectedError,
} from '@studio/db';

import { createLogger, errorName } from '@/lib/log';

import { SIGNATURE_HEADER, VIEWER_HEADER, verifyViewer } from './signature';

const log = createLogger('studio_web.upload_verify');

/** The part of a tusd v2 HTTP hook request this app reads. */
export type HookRequest = {
  Type: string;
  Event: {
    Upload: {
      ID?: string | null;
      Size?: number | null;
      SizeIsDeferred?: boolean;
      Offset?: number;
      MetaData?: Record<string, string>;
      IsPartial?: boolean;
      IsFinal?: boolean;
      Storage?: { Type?: string; Key?: string } | null;
    };
    HTTPRequest: { Method?: string; URI?: string; Header?: Record<string, string[]> };
  };
};

export type HookResponse = {
  RejectUpload?: boolean;
  RejectTermination?: boolean;
  ChangeFileInfo?: { ID: string };
  HTTPResponse?: { StatusCode: number; Body: string; Header: Record<string, string> };
};

/** Size of a stored object in bytes, or null when it does not exist (yet). */
export type StatObject = (objectKey: string) => Promise<number | null>;

export type HookDependencies = {
  db: StudioDatabase;
  secret: string;
  maxUploadBytes: number;
  /** First bytes of a stored object, to recognise its container. */
  readHead: (objectKey: string) => Promise<Uint8Array>;
  statObject: StatObject;
  now?: () => number;
};

const STATUS: Record<UploadRejection | 'unauthorized' | 'invalid_request', number> = {
  unauthorized: 401,
  invalid_request: 400,
  recording_not_found: 404,
  recording_locked: 409,
  role_not_needed: 400,
  unsupported_extension: 415,
  empty_file: 400,
  too_large: 413,
  part_taken: 409,
};

const reject = (code: keyof typeof STATUS, field: 'RejectUpload' | 'RejectTermination') => ({
  [field]: true,
  HTTPResponse: {
    StatusCode: STATUS[code],
    Body: JSON.stringify({ code }),
    Header: { 'Content-Type': 'application/json' },
  },
});

/** Go canonicalises header names (X-Studio-Viewer); compare case-insensitively. */
const header = (request: HookRequest, name: string): string | undefined => {
  const headers = request.Event.HTTPRequest.Header ?? {};
  const key = Object.keys(headers).find((item) => item.toLowerCase() === name);

  return key ? headers[key]?.[0] : undefined;
};

const viewerOf = (request: HookRequest, deps: HookDependencies) =>
  verifyViewer(
    deps.secret,
    header(request, VIEWER_HEADER),
    header(request, SIGNATURE_HEADER),
    deps.now?.(),
  );

/** The object key of a stored upload: tusd's S3 key, or the ID before its `+multipart` part. */
const storedKey = (request: HookRequest): string | null => {
  const upload = request.Event.Upload;
  const candidate = upload.Storage?.Key ?? upload.ID?.split('+')[0] ?? '';
  const parsed = objectKeySchema.safeParse(candidate);

  return parsed.success && parsed.data.includes('/originals/') ? parsed.data : null;
};

const preCreate = (request: HookRequest, deps: HookDependencies, viewer: string): HookResponse => {
  const upload = request.Event.Upload;
  const metadata = uploadMetadataSchema.safeParse(upload.MetaData ?? {});

  // Concatenation and deferred lengths are not needed and would bypass the size check.
  if (!metadata.success || upload.SizeIsDeferred || upload.IsPartial || upload.IsFinal) {
    return reject('invalid_request', 'RejectUpload');
  }

  try {
    const registered = registerUpload(deps.db, {
      metadata: metadata.data,
      sizeBytes: upload.Size ?? 0,
      maxBytes: deps.maxUploadBytes,
      createdBy: viewer,
    });

    return { ChangeFileInfo: { ID: registered.objectKey } };
  } catch (error) {
    if (error instanceof UploadRejectedError) {
      return reject(error.code, 'RejectUpload');
    }

    throw error;
  }
};

/**
 * Checks a finished part (size and container) and records the result. Used by the
 * post-finish hook and again when the upload page loads, in case the hook could not reach
 * storage. Parts still being uploaded have no final object yet and are left alone.
 */
export const verifyUpload = async (
  deps: Pick<HookDependencies, 'db' | 'readHead' | 'statObject'>,
  objectKey: string,
): Promise<void> => {
  const upload = findUploadByKey(deps.db, objectKey);

  if (!upload || upload.status !== 'uploading') {
    return;
  }

  let sizeBytes: number | null;
  let rejection: string | null = null;
  const fields = { recording_id: upload.recordingId, role: upload.role, part: upload.part };

  try {
    sizeBytes = await deps.statObject(objectKey);

    if (sizeBytes === null) {
      log.debug('upload not stored yet, checked again later', fields);

      return;
    }

    const family = detectMediaFamily(await deps.readHead(objectKey));

    if (!family || family !== ROLE_EXTENSIONS[upload.role][upload.extension]) {
      rejection = 'unrecognized_format';
    }
  } catch (error) {
    // Storage unreachable: stays unfinished and is checked again on the next page load.
    log.warn('upload check postponed: storage unreachable', {
      ...fields,
      error: errorName(error),
    });

    return;
  }

  finishUpload(deps.db, { objectKey, sizeBytes, rejection });

  if (rejection) {
    log.warn(`upload rejected after check: ${rejection}`, { ...fields, size_bytes: sizeBytes });
  } else {
    log.info('upload finished and verified', { ...fields, size_bytes: sizeBytes });
  }
};

const postFinish = async (request: HookRequest, deps: HookDependencies): Promise<HookResponse> => {
  const key = storedKey(request);

  if (key) {
    await verifyUpload(deps, key);
  }

  return {};
};

const preTerminate = (request: HookRequest, deps: HookDependencies): HookResponse => {
  const key = storedKey(request);
  const upload = key ? findUploadByKey(deps.db, key) : null;

  if (!key || !upload) {
    return reject('recording_not_found', 'RejectTermination');
  }

  try {
    removeUpload(deps.db, { recordingId: upload.recordingId, objectKey: key });

    return {};
  } catch (error) {
    if (error instanceof UploadRejectedError) {
      return reject(error.code, 'RejectTermination');
    }

    throw error;
  }
};

/**
 * tusd hook endpoint logic. Every hook needs the signed viewer assertion that only the
 * /files proxy can produce, so a request reaching tusd or this endpoint any other way
 * cannot create, finish or delete uploads.
 */
export const handleHook = async (
  request: HookRequest,
  deps: HookDependencies,
): Promise<HookResponse> => {
  const viewer = viewerOf(request, deps);
  const field = request.Type === 'pre-terminate' ? 'RejectTermination' : 'RejectUpload';

  if (!viewer) {
    return reject('unauthorized', field);
  }

  switch (request.Type) {
    case 'pre-create':
      return preCreate(request, deps, viewer);
    case 'post-finish':
      return postFinish(request, deps);
    case 'pre-terminate':
      return preTerminate(request, deps);
    default:
      return {};
  }
};

/**
 * Loggable summary of a hook and its answer: IDs, sizes and the rejection code. The file
 * name in the metadata stays out of the logs.
 */
export const hookLogFields = (request: HookRequest, response: HookResponse) => {
  const upload = request.Event.Upload;
  const metadata = upload.MetaData ?? {};
  let code: string | undefined;

  try {
    code = (JSON.parse(response.HTTPResponse?.Body ?? '{}') as { code?: string }).code;
  } catch {
    code = undefined;
  }

  return {
    hook: request.Type,
    recording_id: metadata.recordingId,
    role: metadata.role,
    part: metadata.part ? Number(metadata.part) : undefined,
    size_bytes: upload.Size ?? undefined,
    offset: upload.Offset,
    rejected: Boolean(response.RejectUpload || response.RejectTermination),
    code,
  };
};
