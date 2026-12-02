import process from 'node:process';
import * as p from '@clack/prompts';
import { Command } from 'commander';
import nodePath from 'node:path';
import dotenv from 'dotenv';
import pkg from '../package.json' with { type: 'json' };
import { helpConfig } from './lib/help.ts';
import { findWorkspaceRoot, hasBackend, noProjectMessage } from './lib/workspace.ts';
import {
	hasSuperuserCredentials,
	missingBackendMessage,
	missingCredentialsMessage
} from './lib/backend-gate.ts';
import { bless } from './commands/bless.ts';
import { create } from './commands/create.ts';
import { templates } from './commands/templates.ts';
import { generate } from './commands/generate.ts';
import { enable } from './commands/enable.ts';
import { disable } from './commands/disable.ts';
import { destroy } from './commands/destroy.ts';
import { ui } from './commands/ui.ts';
import { legal } from './commands/legal.ts';
import { fixtures } from './commands/fixtures.ts';
import { seeds } from './commands/seeds.ts';
import { signup } from './commands/signup.ts';
import { login } from './commands/login.ts';
import { logout } from './commands/logout.ts';
import { whoami } from './commands/whoami.ts';
import { migrate } from './commands/migrate.ts';
import { dev } from './commands/dev.ts';
import { build } from './commands/build.ts';
import { preview } from './commands/preview.ts';
import { sync } from './commands/sync.ts';
import { hasLocalDatabase } from './lib/pocketbase.ts';
import { provision } from './commands/provision.ts';
import { deploy } from './commands/deploy.ts';
import { link } from './commands/link.ts';
import { env } from './commands/env.ts';
import { status } from './commands/status.ts';
import { rollback } from './commands/rollback.ts';
import { logs } from './commands/logs.ts';
import { admin } from './commands/admin.ts';
import { users } from './commands/users.ts';
import { backup } from './commands/backup.ts';
import { restore } from './commands/restore.ts';
import { targets } from './commands/targets.ts';
import { testHarness, testServer } from './commands/test.ts';
import { routes } from './commands/routes.ts';
import { i18n } from './commands/i18n.ts';
import { cms } from './commands/cms.ts';
import { workflows } from './commands/workflows.ts';

/**
 * Commands that never touch the database, whether or not the project has one.
 */
const NO_BACKEND_COMMMANDS = new Set([
	'bless',
	'create',
	'templates',
	'signup',
	'login',
	'logout',
	'whoami',
	'legal',
	'ui',
	'routes',
	'i18n',
	'generate schema',
	'generate form',
	// Only delete the files their generators wrote, so they must work wherever
	// those generators do.
	'destroy schema',
	'destroy form',
	// The CMS keeps its own SQLite database and editors; PocketBase is never involved.
	'enable cms',
	// Adds PocketBase to a project that has none, so it can never require one.
	'enable backend',
	// Analytics only touches the root layout and .env; it must work on static sites.
	'enable analytics',
	// The model is called from a SvelteKit endpoint; PocketBase is only read for
	// the signed-in check when auth is on.
	'enable ai',
	// Both only delete files and strip .env, so they run wherever enabling did.
	'disable ai',
	'disable analytics',
	// The cart never reads PocketBase. Stripe's cart needs the backend, which
	// its `requires` says, so a static project is refused there instead.
	'enable ecommerce',
	'disable ecommerce',
	// With -t these only write PB_SMTP_* to a target's environment, from
	// anywhere. In a project they also run a pattern, and `enable email` says so
	// itself when there is no backend.
	'enable email',
	'disable email',
	// Writes a GitHub Actions workflow and reads `.vela/project.json`.
	'enable ci',
	// Only wires hooks, reroute and the root layout; no collections involved.
	'enable content-negotiation',
	'disable content-negotiation',
	// The card is rendered by a SvelteKit endpoint, prerendered on a static site.
	'enable og',
	'disable og',
	// Posts are mdsvex files on disk.
	'enable blog',
	// Translations live in wuchale catalogs.
	'enable i18n',
	'disable i18n',
	'cms',
	// Upgrades the project's code; a static project has no backend to need.
	'migrate sveltekit-3',
	// Server commands talk to a VPS over SSH, never to the local database.
	'provision',
	'env',
	'status',
	'rollback',
	'logs',
	'admin',
	// Acts on whichever target `-t` names; the local path reads the project's own
	// credentials itself, like `admin create`.
	'users',
	'targets',
	'link',
	// Acts on whichever target `-t` names; the local path reads the project's
	// own credentials rather than requiring them in this process.
	'backup',
	'restore',
	'seeds load',
	'workflows',
	// Removes a copy from its server. `destroy resource` and `destroy scaffold`
	// drop collections and stay gated.
	'destroy deployment'
]);

/**
 * Commands that need PocketBase for one provider and not another, so they gate
 * themselves with `assertBackendReady` once the provider is known: Stripe
 * payments keeps its catalog in PocketBase, Shopify keeps it at Shopify.
 */
const PROVIDER_GATED_COMMANDS = new Set([
	'enable payments',
	'disable payments',
	// Stripe's shop reads PocketBase; Shopify's and WhatsApp's run on a static site.
	'generate shop',
	'destroy shop'
]);

/**
 * Commands that drive the frontend build and so work with or without a backend.
 * In a backend project they still start PocketBase, which is why they are not in
 * NO_BACKEND_COMMMANDS.
 */
const BACKEND_OPTIONAL_COMMANDS = new Set(['dev', 'build', 'preview', 'deploy']);

/**
 * Commands that create their own superuser for a throwaway database, so the
 * credentials in `.env` are never read.
 */
const SELF_CREDENTIALED_COMMANDS = new Set(['test:server', 'test:harness']);

export const program = new Command()
	.name(pkg.name)
	.description(pkg.description)
	.version(pkg.version, '-v, --version')
	.configureHelp(helpConfig);

program.hook('preAction', (_thisCommand, actionCommand) => {
	// Resolved from the workspace root rather than the cwd: dotenv's default
	// would miss `.env` for anything run from a subdirectory, which `-t local`
	// makes visible the moment a command reads or writes it.
	const envRoot = findWorkspaceRoot() ?? process.cwd();
	dotenv.config({ path: nodePath.join(envRoot, '.env'), quiet: true });

	const path = getCommandPath(actionCommand);
	if (NO_BACKEND_COMMMANDS.has(path)) return;
	if (PROVIDER_GATED_COMMANDS.has(path)) return;
	const top = path.split(' ', 1)[0];
	if (NO_BACKEND_COMMMANDS.has(top)) return;

	// Outside any project the answer is not `vela enable backend`.
	if (!findWorkspaceRoot()) {
		p.log.error(noProjectMessage());
		p.log.message();
		p.cancel('Operation failed.');
		process.exit(1);
	}

	// Frontend commands carry on without PocketBase; anything that needs the
	// database says so plainly rather than sending the user off to look for a
	// .env that would not help.
	if (!hasBackend()) {
		if (BACKEND_OPTIONAL_COMMANDS.has(top)) return;

		p.log.error(missingBackendMessage(`vela ${path}`));
		p.log.message();
		p.cancel('Operation failed.');
		process.exit(1);
	}

	if (SELF_CREDENTIALED_COMMANDS.has(path)) return;
	// The visual schema editor runs on a throwaway database with its own
	// superuser; the project's credentials are not read.
	if (path === 'generate migration' && actionCommand.opts().ai) return;

	// `vela sync` with no local database has nothing to sign in to: it says so
	// in one line and exits 0 (the scaffold's `prepare` script runs it on every
	// install, a fresh CI checkout included).
	if (path === 'sync' && !hasLocalDatabase(findWorkspaceRoot() ?? process.cwd())) return;

	if (!hasSuperuserCredentials()) {
		p.log.error(missingCredentialsMessage());
		p.log.message();
		p.cancel('Operation failed.');
		process.exit(1);
	}
});

function getCommandPath(cmd: Command): string {
	const names: string[] = [];
	let current: Command | null = cmd;
	while (current && current.parent) {
		names.unshift(current.name());
		current = current.parent;
	}
	return names.join(' ');
}

for (const command of [
	bless,
	create,
	templates,
	generate,
	enable,
	disable,
	destroy,
	ui,
	legal,
	fixtures,
	seeds,
	signup,
	login,
	logout,
	whoami,
	migrate,
	dev,
	build,
	preview,
	sync,
	provision,
	deploy,
	rollback,
	status,
	logs,
	env,
	admin,
	users,
	backup,
	restore,
	targets,
	link,
	testServer,
	routes,
	i18n,
	cms,
	workflows
]) {
	program.addCommand(command);
}
// Started by vitest through `vela/testing`, never by hand.
program.addCommand(testHarness, { hidden: true });
