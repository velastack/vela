import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { excludeGlob, parseSvFailure, svArgs, svBin } from './kit3-migrate.ts';

describe('excludeGlob', () => {
	const files = [
		'src/routes/[slug]/+page.server.ts',
		'src/routes/(app)/a(1).spec.ts',
		'src/lib/x.spec.ts'
	];
	const glob = excludeGlob(files);

	test.each(files)('rejects %s', (file) => {
		expect(path.matchesGlob(file, glob)).toBe(false);
	});

	test.each([
		'src/routes/[slug]/+page.svelte',
		'src/routes/[slug]/+page.server.js',
		'src/routes/(app)/b.spec.ts',
		'src/routes/blog/+page.server.ts',
		'src/lib/y.spec.ts',
		'src/lib/sub/x.spec.ts',
		'src/hooks.server.ts',
		'vite.config.ts',
		'package.json',
		'test/setup.ts'
	])('accepts %s', (file) => {
		expect(path.matchesGlob(file, glob)).toBe(true);
	});
});

describe('sv invocation', () => {
	test('the flags sv 1.0 takes, through the bin vela depends on', () => {
		expect(svArgs('/p', 'all', [])).toEqual([
			'migrate',
			'sveltekit-3',
			'--cwd',
			'/p',
			'--tasks',
			'all',
			'--confirm',
			'--no-install',
			'--no-git-check'
		]);
		const bin = svBin();
		expect(fs.existsSync(bin)).toBe(true);
		expect(path.basename(bin)).toBe('bin.mjs');
	});

	test('parseSvFailure reads the task and file out of colored output', () => {
		const output =
			"\u001b[33m▲  Task 'imports' failed: Unable to process 'src/lib/a.spec.ts'. Reason: Unterminated template literal\u001b[39m\n└  Migration failed.";
		expect(parseSvFailure(output)).toEqual({
			task: 'imports',
			file: 'src/lib/a.spec.ts',
			message: "Unable to process 'src/lib/a.spec.ts'. Reason: Unterminated template literal"
		});
		expect(parseSvFailure("Task 'paths' failed: boom")).toEqual({ task: 'paths', message: 'boom' });
		expect(parseSvFailure('all good')).toBeNull();
	});
});
