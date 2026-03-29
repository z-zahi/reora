export class RedirectError extends Error {
  readonly location: string;
  readonly status: number;

  constructor(location: string, status: number = 303) {
    super(`Redirect to "${location}".`);
    this.name = "RedirectError";
    this.location = location;
    this.status = status;
  }
}

export class NotFoundError extends Error {
  constructor() {
    super("Requested resource was not found.");
    this.name = "NotFoundError";
  }
}

export function redirect(location: string): never {
  throw new RedirectError(location, 303);
}

export function permanentRedirect(location: string): never {
  throw new RedirectError(location, 308);
}

export function notFound(): never {
  throw new NotFoundError();
}

export function isRedirectError(error: unknown): error is RedirectError {
  return error instanceof RedirectError;
}

export function isNotFoundError(error: unknown): error is NotFoundError {
  return error instanceof NotFoundError;
}
