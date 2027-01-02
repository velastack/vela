import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { performance } from 'node:perf_hooks';
import type { ChildProcess } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { Command, InvalidArgumentError } from 'commander';
import type { InlineConfig } from 'vite';
import pc from 'picocolors';
import { warnIfKit2 } from '../lib/kit-version.ts';
import type PocketBase from 'pocketbase';
import { helpConfig } from '../lib/help.ts';
import { onTerminate } from '../lib/terminate.ts';
import { DATA_DIR, MIGRATIONS_DIR } from '../lib/constants.ts';
import { createPocketbaseClient, firstFreePort, startPocketbaseServe } from '../lib/pocketbase.ts';
import { createPocketbaseLogFilter } from '../lib/pocketbase-log-filter.ts';
import { readSite, SITE_FILE } from '../lib/site.ts';
import { findWorkspaceRoot, hasBackend, localDataDir } from '../lib/workspace.ts';
import { loadVite } from '../lib/vite.ts';
import {
	createRegenerator,
	watchPocketbaseTypes,
	writePocketbaseTypes
} from '../lib/pocketbase-types.ts';
import { migrateTsconfigTypesInclude, TSCONFIG_TYPES_MOVED } from '../lib/config-merge.ts';

/**
 * Vite dev-server flags worth forwarding, spelled exactly as vite's own CLI
 * spells them so anything learned there carries over. `--open` is the one
 * `vela create` tells users to run.
 */
interface DevOptions {
	open?: boolean | string;
	host?: boolean | string;
	port?: number;
	cors?: boolean;
	strictPort?: boolean;
	force?: boolean;
	allSql?: boolean;
}

/** Everything except `--force` and `--all-sql`, which are not vite server options. */
type ServerFlags = Omit<DevOptions, 'force' | 'allSql'>;

function parsePort(value: string): number {
	const port = Number(value);
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new InvalidArgumentError('must be a whole number between 1 and 65535.');
	}
	return port;
}

export const dev = new Command('dev')
	.description('start the development server')
	.option('--open [path]', 'open the app in a browser once the server is ready')
	.option('--host [host]', 'expose the server on the network')
	.option('--port <port>', 'port to listen on', parsePort)
	.option('--strictPort', 'exit if the port is already in use instead of taking the next one')
	.option('--cors', 'enable CORS')
	.option('--force', 're-bundle dependencies, ignoring the optimizer cache')
	.option('--all-sql', 'also print the auth lookup PocketBase runs on every request')
	.configureHelp(helpConfig)
	.action(async (options: DevOptions) => {
		const cwd = process.cwd();
		warnIfKit2(findWorkspaceRoot(cwd) ?? cwd, (m) => console.warn(pc.yellow(`▲ ${m}`)));

		// Every other context reads the data directory out of the environment, so
		// the one this machine uses has to be there too — otherwise the fallback
		// is the only code path local development ever exercises.
		process.env.VELA_DATA_DIR ??= localDataDir(cwd);
		const startTime = performance.now();

		const { createServer, resolveConfig, version } = await loadVite(cwd);

		const viteMetadataDir = path.join(cwd, 'node_modules', '.vite');
		const viteMetadataFile = path.join(viteMetadataDir, '_pocketbase_metadata.json');

		// Only forward what was actually passed: an explicit `undefined` here would
		// still be merged over whatever vite.config.ts sets.
		const serverOptions: ServerFlags = {};
		if (options.open !== undefined) serverOptions.open = options.open;
		if (options.host !== undefined) serverOptions.host = options.host;
		if (options.port !== undefined) serverOptions.port = options.port;
		if (options.cors !== undefined) serverOptions.cors = options.cors;
		if (options.strictPort !== undefined) serverOptions.strictPort = options.strictPort;

		// `--force` is not a server option: vite's CLI strips it from the server
		// config and passes it as `forceOptimizeDeps`. Typed as vite's own
		// `InlineConfig` so a renamed or dropped option fails `lint:ts` here
		// rather than being silently ignored at runtime.
		const inlineConfig: InlineConfig = {
			server: serverOptions
		};
		if (options.force !== undefined) inlineConfig.forceOptimizeDeps = options.force;

		let pbProc: ChildProcess | undefined;
		// A static project has no PocketBase to start, and nothing to sync types from.
		const backend = hasBackend(cwd);
		const needsStart = backend && !process.env.POCKETBASE_URL;

		const cleanup = () => {
			if (pbProc?.pid) pbProc.kill();
			if (fs.existsSync(viteMetadataFile)) fs.rmSync(viteMetadataFile);
		};

		if (needsStart) {
			// PocketBase gets the app's name and origin from its environment, the
			// same way a deployed instance does, so nothing is written to its
			// settings behind the admin panel's back. The origin is the dev
			// server's, which has not started yet: its config is resolved as vite
			// would, the port probed from the configured one, and vite then told
			// to take exactly that port.
			const resolved = await resolveConfig(inlineConfig, 'serve');
			const configuredHost = resolved.server.host;
			const viteHost =
				typeof configuredHost === 'string' && !['0.0.0.0', '::'].includes(configuredHost)
					? configuredHost
					: 'localhost';
			const wanted = resolved.server.port ?? 5173;
			const vitePort = resolved.server.strictPort ? wanted : await firstFreePort(wanted, viteHost);
			serverOptions.port = vitePort;
			serverOptions.strictPort = true;

			const site = await readSite(cwd);
			if (!site?.name) {
				console.log(
					pc.dim(
						`No app name in ${SITE_FILE}, so PocketBase keeps the one it has. Add ` +
							`\`export const site = { name: '…', url: '…' }\` there to set it from code.`
					)
				);
			}

			const dataDir = path.join(cwd, DATA_DIR);
			const started = await startPocketbaseServe({
				dataDir,
				migrationsDir: MIGRATIONS_DIR,
				hooksDir: path.join(dataDir, 'hooks'),
				dev: true,
				stdio: 'pipe',
				env: {
					ORIGIN: `http://${viteHost}:${vitePort}`,
					...(site?.name && { APP_NAME: site.name })
				}
			});
			pbProc = started.proc;
			process.env.POCKETBASE_URL = started.url;

			// PocketBase echoes every query under --dev, including the token lookup
			// behind each authenticated request; with a polling worker that one line
			// buries everything else.
			if (options.allSql) pbProc.stdout?.pipe(process.stdout);
			else pbProc.stdout?.pipe(createPocketbaseLogFilter()).pipe(process.stdout);
			pbProc.stderr?.pipe(process.stderr);
			pbProc.on('error', (err) => console.error('PocketBase error:', err));
			pbProc.on('exit', (code) => console.log(`PocketBase exited with code ${code}`));

			onTerminate(cleanup);
		}

		const server = await createServer(inlineConfig);

		server.httpServer?.on('listening', async () => {
			if (!backend) return;

			const { address, port: vitePort } = server.httpServer!.address() as AddressInfo;
			const viteHost = address === '::1' ? 'localhost' : address;
			await fs.promises.mkdir(viteMetadataDir, { recursive: true });
			await fs.promises.writeFile(
				viteMetadataFile,
				JSON.stringify({
					pocketbaseUrl: process.env.POCKETBASE_URL,
					vitePort,
					viteHost
				})
			);

			const pb = createPocketbaseClient(process.env.POCKETBASE_URL!);
			await pb
				.collection('_superusers')
				.authWithPassword(
					process.env.POCKETBASE_SUPERUSER_EMAIL!,
					process.env.POCKETBASE_SUPERUSER_PASSWORD!
				);

			await startWatchingTypes(cwd, pb);
		});

		await server.listen();

		const hasExistingLogs = process.stdout.bytesWritten > 0 || process.stderr.bytesWritten > 0;
		const startupDurationString = pc.dim(
			`ready in ${pc.reset(pc.bold(Math.ceil(performance.now() - startTime)))} ms`
		);
		server.config.logger.info(
			`\n  ${pc.green(`${pc.bold('VITE')} v${version}`)}  ${startupDurationString}\n`,
			{ clear: !hasExistingLogs }
		);
		server.printUrls();
		server.bindCLIShortcuts({ print: true });
	});

async function startWatchingTypes(cwd: string, pb: PocketBase): Promise<void> {
	const { processTypes } = await import('@velastack/pocketbase-codegen');
	const root = path.resolve(cwd);

	// Both locations, from one fetch of the schema (see lib/pocketbase-types.ts).
	const regenerate = () => writePocketbaseTypes(root, (dir) => processTypes(pb, dir));

	// Never let a first-run failure escape: this runs inside an async
	// `listening` listener, where a rejection takes the process down, and it
	// would also leave the session with no watcher at all. Both SvelteKit and
	// handlePocketbase rely on that watcher to rebuild $types.d.ts after they
	// delete it, so losing it silently disables type sync for the session.
	const written = await regenerate().then(
		() => true,
		() => false
	);
	// Only once the file it points at exists: until then the old include entry
	// still finds whatever an earlier vela left at the old path.
	if (written && migrateTsconfigTypesInclude(root)) console.log(pc.dim(TSCONFIG_TYPES_MOVED));

	// Either copy disappearing means "write them again": handlePocketbase
	// unlinks them when the schema changes, and SvelteKit deletes the copy
	// under `.svelte-kit/types` whenever it rewrites its manifest. One
	// regeneration per disappearance, however many files went.
	watchPocketbaseTypes(root, createRegenerator(regenerate));
}
