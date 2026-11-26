/**
 * Global error handler middleware.
 * Catches all errors thrown in routes/middleware and sends a uniform JSON response.
 *
 * Operational errors (AppError) → send the error message + status code.
 * Unexpected errors → send 500 with generic message (details logged server-side).
 */

/**
 * The one decision: what status this error answers with, and what body goes back.
 *
 * Settled BEFORE anything is logged, so the log and the response can never disagree
 * about how serious this was — and so a branch added here teaches the logger about
 * itself, instead of a newly handled 4xx quietly being recorded as a server fault.
 */
function classify(err) {
  // Known operational error
  if (err.isOperational) {
    return {
      // `|| 500`: AppError takes the status from its caller, so a `new AppError(msg)`
      // with none would otherwise reach res.status(undefined) and throw inside the
      // error handler itself — the one place left with nothing to catch it.
      status: err.statusCode || 500,
      body: {
        success: false,
        message: err.message,
        // Structured facts a screen can render, when the thrower supplied them. The
        // discount floor is the first user: the dialog shows "under by 120" rather than
        // parsing that number back out of an English sentence.
        ...(err.details ? { details: err.details } : {}),
      },
    };
  }

  // Joi validation error
  if (err.isJoi) {
    return {
      status: 400,
      body: {
        success: false,
        message: 'Validation error',
        errors: err.details.map((d) => d.message),
      },
    };
  }

  // PostgreSQL unique violation
  if (err.code === '23505') {
    return {
      status: 409,
      body: { success: false, message: 'A record with this value already exists' },
    };
  }

  // PostgreSQL foreign key violation
  if (err.code === '23503') {
    return {
      status: 400,
      body: { success: false, message: 'Referenced record does not exist' },
    };
  }

  /**
   * PostgreSQL "invalid input syntax" — a malformed id, date or number reached the
   * database as a cast error.
   *
   * `GET /api/sales/not-a-uuid` answered 500 before this: the id went straight into a
   * WHERE clause, Postgres refused to cast it, and an ordinary bad request came back
   * looking like a server fault. That is worth more than a tidier status code — a 500
   * is what you page someone about, so a stream of them from mistyped links buries the
   * real ones.
   *
   * A backstop, not a substitute for validation. Routes that can say something more
   * useful ("category_id must be a uuid") still should; this catches the ones nobody
   * has got to yet, and every route added later.
   *
   *   22P02  invalid_text_representation   ('abc' as a uuid)
   *   22007  invalid_datetime_format
   *   22003  numeric_value_out_of_range
   */
  if (['22P02', '22007', '22003'].includes(err.code)) {
    return {
      status: 400,
      body: {
        success: false,
        message: 'Invalid value in the request — check the identifier, date or number.',
      },
    };
  }

  // Unknown error — don't leak details
  return { status: 500, body: { success: false, message: 'Internal server error' } };
}

/**
 * HOW LOUDLY TO LOG, DECIDED BY HOW SERIOUS IT ACTUALLY IS.
 *
 * Every error used to go to console.error with a stack trace, including the 401 a
 * browser collects each time an access token ages out and the client silently refreshes
 * it. On the production server that single expected event was 723 of the 3,349 lines in
 * the error log, and routine 4xx of every kind came to about a quarter of the file. A
 * genuine fault therefore arrives in a place nobody reads, because the file cries wolf
 * all day.
 *
 * This is the argument the 22P02 branch above already makes about status codes, applied
 * to logging: a signal that fires constantly is not a signal.
 *
 * So anything recognised and answered deliberately with a 4xx gets one line on stdout.
 * The reason is kept rather than dropped, because the request log shows that a call was
 * 401 but never WHY — "Token expired" and "Access denied" are the same line to it.
 * stderr is left for the errors nobody predicted, which keep their trace, because that
 * is what someone debugging actually needs.
 */
function logError(err, req, status) {
  if (process.env.NODE_ENV === 'development') {
    console.error('Error:', err);
    return;
  }

  if (status >= 500) {
    console.error('Error:', err.message, err.stack?.split('\n').slice(0, 3).join('\n'));
    return;
  }

  console.log(`${status} ${req.method} ${req.originalUrl} — ${err.message}`);
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  const { status, body } = classify(err);
  logError(err, req, status);
  return res.status(status).json(body);
}

module.exports = errorHandler;
module.exports.classify = classify;
