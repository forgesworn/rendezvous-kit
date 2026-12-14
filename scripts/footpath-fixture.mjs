import { execFileSync } from 'node:child_process'
/** One synthetic network for compiler, library, timetable and browser checks. */
export const footpathFixture = execFileSync('python3', ['-B', 'server/footpaths_test.py', '-'])
