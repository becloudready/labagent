/** An error the caller can see. The message is safe to show: never put a secret or an internal id list in it. */
export class ServiceError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}
export const notFound = () => new ServiceError('Not found', 404);        // also used for "not yours": do not confirm existence
export const forbidden = (m = 'Not allowed') => new ServiceError(m, 403);
