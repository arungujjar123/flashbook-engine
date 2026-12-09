import { ApiError } from '../api/client';

/** Shows an API error as the server sent it: code, message and request id. */
export function ErrorNotice({ error }: { error: unknown }) {
  if (!error) return null;
  const api = error instanceof ApiError ? error : null;
  return (
    <div
      role="alert"
      className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm"
    >
      <p className="font-semibold text-rose-300">
        {api ? `${api.status || ''} ${api.code}`.trim() : 'Error'}
      </p>
      <p className="text-rose-100">{error instanceof Error ? error.message : String(error)}</p>
      {api?.retryAfterSeconds && (
        <p className="mt-1 text-rose-200">Try again in {api.retryAfterSeconds} s.</p>
      )}
      {api?.requestId && (
        <p className="mt-1 font-mono text-xs text-rose-300/70">request {api.requestId}</p>
      )}
    </div>
  );
}
