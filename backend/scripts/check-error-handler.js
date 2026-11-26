/*
 * THE ERROR HANDLER ANSWERS THE SAME AS IT ALWAYS DID, AND LOGS BY SEVERITY.
 *
 * Every failed request in the app goes through this one function, so a mistake in it is
 * a mistake in every error message the shop sees. It was restructured so the status is
 * decided once and drives both the log and the response; this asserts the responses did
 * not move, branch by branch.
 *
 * And it guards the point of the change: an expected 4xx must not reach stderr. That is
 * not cosmetic. The production error log was about a quarter routine 4xx — 723 lines of
 * "Token expired" alone — which is how a real fault ends up somewhere nobody looks.
 */
process.env.NODE_ENV = 'production';

const errorHandler = require('../src/middleware/errorHandler');
const AppError = require('../src/utils/AppError');

let failures = 0;
const line = '='.repeat(60);

function check(label, got, want) {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a === b) {
    console.log(`  ok    ${label}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${label}`);
    console.log(`          expected ${b}`);
    console.log(`          got      ${a}`);
  }
}

/** Run one error through the real handler, capturing the response and both streams. */
function run(err, req = {}) {
  const out = [];
  const errs = [];
  const origLog = console.log;
  const origErr = console.error;
  console.log = (...a) => out.push(a.join(' '));
  console.error = (...a) => errs.push(a.join(' '));

  let status;
  let body;
  const res = {
    status(s) { status = s; return this; },
    json(b) { body = b; return this; },
  };

  try {
    errorHandler(err, { method: 'GET', originalUrl: '/api/thing', ...req }, res, () => {});
  } finally {
    console.log = origLog;
    console.error = origErr;
  }

  return { status, body, stdout: out, stderr: errs };
}

console.log('\nerror handler');
console.log(line);

// --- the responses, branch by branch ---------------------------------------------
let r = run(new AppError('Token expired', 401));
check('401 AppError keeps its status and message',
  { status: r.status, body: r.body },
  { status: 401, body: { success: false, message: 'Token expired' } });

const withDetails = new AppError('Under the floor', 400);
withDetails.details = { under_by: 120 };
r = run(withDetails);
check('structured details still ride along',
  { status: r.status, body: r.body },
  { status: 400, body: { success: false, message: 'Under the floor', details: { under_by: 120 } } });

r = run(Object.assign(new Error('bad'), {
  isJoi: true,
  details: [{ message: '"size" is required' }],
}));
check('a Joi error is a 400 listing what failed',
  { status: r.status, body: r.body },
  { status: 400, body: { success: false, message: 'Validation error', errors: ['"size" is required'] } });

r = run(Object.assign(new Error('dup'), { code: '23505' }));
check('a unique violation is a 409',
  { status: r.status, body: r.body },
  { status: 409, body: { success: false, message: 'A record with this value already exists' } });

r = run(Object.assign(new Error('fk'), { code: '23503' }));
check('a foreign key violation is a 400',
  { status: r.status, body: r.body },
  { status: 400, body: { success: false, message: 'Referenced record does not exist' } });

for (const code of ['22P02', '22007', '22003']) {
  r = run(Object.assign(new Error('cast'), { code }));
  check(`a malformed value (${code}) is a 400, not a server fault`,
    { status: r.status, body: r.body },
    {
      status: 400,
      body: { success: false, message: 'Invalid value in the request — check the identifier, date or number.' },
    });
}

r = run(new Error('something nobody predicted'));
check('an unknown error is a 500 and leaks nothing',
  { status: r.status, body: r.body },
  { status: 500, body: { success: false, message: 'Internal server error' } });

// An AppError thrown without a status must not make res.status(undefined) throw inside
// the error handler — the one place with nothing left to catch it.
r = run(new AppError('no status given'));
check('an AppError with no status falls back to 500',
  r.status, 500);

console.log(line);

// --- the point of the change ------------------------------------------------------
r = run(new AppError('Token expired', 401));
check('a routine 401 does NOT reach stderr', r.stderr.length, 0);
check('...it is kept on stdout instead', r.stdout.length, 1);
check('...with the reason, not just the status',
  r.stdout[0].includes('Token expired') && r.stdout[0].includes('401') && r.stdout[0].includes('/api/thing'),
  true);

r = run(Object.assign(new Error('dup'), { code: '23505' }));
check('a recognised 409 stays off stderr too', r.stderr.length, 0);

r = run(new Error('something nobody predicted'));
check('an unexpected 500 DOES reach stderr', r.stderr.length, 1);
check('...and keeps a stack trace to debug from',
  r.stderr[0].includes('something nobody predicted') && r.stderr[0].includes('at '),
  true);

console.log(line);
if (failures) {
  console.log(`${failures} FAILED\n`);
  process.exit(1);
}
console.log('all passed\n');
