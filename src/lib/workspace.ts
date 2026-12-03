import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import pc from 'picocolors';
import { APP_DIR, PUBLIC_DIR, DATA_DIR } from './constants.ts';
import { readComponentsJson } from './components-json.ts';
import { readPackageJson } from './package-json.ts';
import { detectProviders, type DetectedProviders } from '@velastack/patterns';

export type Ui = 'shadcn' | 'plain';

export interface Features {
	auth: boolean;
	api: boolean;
	apiKeys: boolean;
	backend: boolean;
	i18n: boolean;
	teams: boolean;
	payments: boolean;
	blog: boolean;
	contentNegotiation: boolean;
	cms: boolean;
	/** The workflow runtime; in the base template since 0.13, so older projects lack it. */
	workflows: boolean;
	/** WhatsApp sign-in on the auth pages (`vela enable whatsapp`). */
	whatsapp: boolean;
	/** A cart (`src/lib/cart.svelte.ts`, from `vela enable ecommerce`). */
	ecommerce: boolean;
	/** In-app notifications (`src/lib/server/notifications.ts`, from `vela enable notifications`). */
	notifications: boolean;
	/** Stripe subscriptions (`vela enable subscriptions`), by their sync workflow. */
	subscriptions: boolean;
	/** Orders recorded from Stripe Checkout (`vela enable orders`), by their webhook handlers. */
	orders: boolean;
	/** Outgoing email as code (`src/lib/server/mail.ts`, from `vela enable email`). */
	email: boolean;
	/** The component kit generators can assume; `plain` means native elements. */
	ui: Ui;
}

/**
 * What `getWorkspace` detects. `payments` is left out: it comes from the
 * provider markers (`detectWorkspace` in `providers.ts`), which take a
 * TypeScript parse most commands have no use for.
 */
export type WorkspaceFeatures = Omit<Features, 'payments'>;

/**
 * The route groups the project has, as directory names under `src/routes`.
 * `null` means there is no such group, as in a SvelteKit project vela did not
 * create, so patterns place default routes directly under `src/routes`.
 */
export interface RouteGroups {
	public: string | null;
	app: string | null;
}

export interface Workspace {
	workspaceRootDir: string;
	routesDir: string;
	publicRoutesDir: string;
	appRoutesDir?: string;
	routeGroups: RouteGroups;
	isAppMode: boolean;
	features: WorkspaceFeatures;
}

/**
 * Nearest ancestor holding a package.json, or null when there is none.
 */
export function findWorkspaceRoot(from: string = process.cwd()): string | null {
	let currentDir = from;

	while (currentDir !== path.parse(currentDir).root) {
		if (fs.existsSync(path.join(currentDir, 'package.json'))) return currentDir;
		currentDir = path.dirname(currentDir);
	}

	return null;
}

/**
 * Whether the project has a PocketBase backend at all.
 *
 * The `data` directory is the marker: `vela create` writes it for backend
 * templates and `vela enable backend` adds it to an existing project, while the
 * static template has none. Commands that would start or talk to PocketBase
 * have to check this first — a project without one has no database, and
 * therefore no credentials to ask for.
 *
 * The directory alone is not enough. It is also `VELA_DATA_DIR`, where a
 * self-hosted CMS keeps `cms.sqlite`, so a project on adapter-node with a CMS
 * and no PocketBase grows a `data/` the first time it runs. The PocketBase
 * client, which every backend template and `enable backend` installs, tells the
 * two apart.
 *
 * Kept in step with `Features.backend`, which is derived from the same marker.
 */
export function hasBackend(from: string = process.cwd()): boolean {
	const root = findWorkspaceRoot(from);
	return root !== null && isBackendRoot(root);
}

const POCKETBASE_PACKAGES = ['pocketbase-sveltekit', '@velastack/pocketbase'];

function isBackendRoot(root: string): boolean {
	if (!fs.existsSync(path.join(root, DATA_DIR))) return false;
	return POCKETBASE_PACKAGES.some((name) => hasDependency(root, name));
}

/**
 * Where this project keeps the state that is not source.
 *
 * The same directory on a server is `shared/pb_data`, which is the whole reason
 * `vela` puts it in the environment as `VELA_DATA_DIR` instead of letting an app
 * work it out from its own working directory. That one is the project root here
 * and a release directory there, so an app that derives the path lands its
 * database inside a release — where the next deploy leaves it behind and the
 * pruner eventually deletes it.
 */
/**
 * Whether the project has API routes of its own. The minimal template ships
 * `src/routes/api/README.md`, so the directory existing proves nothing; only
 * entries besides that README count.
 */
export function hasApiRoutes(root: string): boolean {
	const dir = path.join(root, 'src', 'routes', 'api');
	if (!fs.existsSync(dir)) return false;
	return fs.readdirSync(dir).some((entry) => entry !== 'README.md');
}

/** Whether `package.json` lists the package, in either dependency block. */
export function hasDependency(root: string, name: string): boolean {
	const pkg = readPackageJson(path.join(root, 'package.json'));
	return Boolean(pkg.dependencies?.[name] || pkg.devDependencies?.[name]);
}

export function localDataDir(from: string = process.cwd()): string {
	return path.join(findWorkspaceRoot(from) ?? from, DATA_DIR);
}

/**
 * What a command run outside any project says: where it looked, and the two
 * ways out. One wording for every command, whichever check finds it first.
 */
export function noProjectMessage(from: string = process.cwd()): string {
	return (
		`There is no vela project here: no package.json in ${from} or any parent directory.\n\n` +
		`cd into your app, or run ${pc.cyan('vela create')} to start one.`
	);
}

export async function getWorkspace(): Promise<Workspace> {
	const workspaceRootDir = findWorkspaceRoot();

	if (!workspaceRootDir) {
		throw new Error(noProjectMessage());
	}

	const routesDir = path.join('src', 'routes');
	const fullRoutesPath = path.join(workspaceRootDir, routesDir);

	if (!fs.existsSync(fullRoutesPath)) {
		throw new Error('Could not find src/routes directory');
	}

	const routeGroups = detectRouteGroups(workspaceRootDir);
	const publicRoutesDir = path.join(routesDir, routeGroups.public ?? '');
	const isAppMode = routeGroups.app !== null;
	const appRoutesDir = routeGroups.app ? path.join(routesDir, routeGroups.app) : undefined;

	const features = detectFeatures(workspaceRootDir, { isAppMode });

	return {
		workspaceRootDir,
		routesDir,
		publicRoutesDir,
		appRoutesDir,
		routeGroups,
		isAppMode,
		features
	};
}

export function detectRouteGroups(root: string): RouteGroups {
	const group = (name: string) =>
		fs.existsSync(path.join(root, 'src', 'routes', name)) ? name : null;
	return { public: group(PUBLIC_DIR), app: group(APP_DIR) };
}

/**
 * shadcn markup needs both halves: `components.json` is what `shadcn-svelte
 * add` reads, and the dependency is what the installed components import. A
 * project with neither gets native elements, which need nothing installed.
 */
export function detectUi(root: string): Ui {
	const pkg = readPackageJson(path.join(root, 'package.json'));
	const hasDep = (name: string) => Boolean(pkg.dependencies?.[name] || pkg.devDependencies?.[name]);
	const shadcn =
		readComponentsJson(root) !== undefined && (hasDep('shadcn-svelte') || hasDep('bits-ui'));
	return shadcn ? 'shadcn' : 'plain';
}

/** The file `vela enable email` writes first, and the one the feature is detected by. */
export const EMAIL_WIRING = 'src/lib/server/mail.ts';

function detectFeatures(root: string, { isAppMode }: { isAppMode: boolean }): WorkspaceFeatures {
	const has = (rel: string) => fs.existsSync(path.join(root, rel));
	const pkg = readPackageJson(path.join(root, 'package.json'));
	const hasDep = (name: string) => Boolean(pkg.dependencies?.[name] || pkg.devDependencies?.[name]);

	return {
		auth: isAppMode,
		api: hasApiRoutes(root),
		apiKeys: has('src/routes/api/api-keys') || has('src/routes/(app)/api-keys'),
		backend: isBackendRoot(root),
		i18n: has('wuchale.config.js') || hasDep('wuchale'),
		teams: has('src/routes/(app)/teams') || has('src/lib/teams'),
		blog: hasDep('mdsvex'),
		contentNegotiation: hasDep('sveltekit-negotiate'),
		cms: hasDep('@velastack/cms'),
		workflows: has('src/lib/server/workflows.ts'),
		// The code page, not src/lib/server/whatsapp.ts, which goes once the
		// PocketBase SDK has WhatsApp.
		whatsapp: has('src/routes/(public)/(auth)/whatsapp'),
		// The cart store every provider's ecommerce files share a path for.
		ecommerce: has('src/lib/cart.svelte.ts'),
		notifications: has('src/lib/server/notifications.ts'),
		subscriptions: has('src/lib/workflows/sync-stripe-subscriptions.ts'),
		orders: has('src/routes/webhooks/stripe/handlers/checkout'),
		email: has(EMAIL_WIRING),
		ui: detectUi(root)
	};
}

/**
 * The workspace plus the providers in use (`{ payments: "stripe" }`), for a
 * pattern run. Kept apart from `getWorkspace` because reading the providers
 * parses `src/env.ts`, which the many commands that only want the root skip.
 */
export async function detectWorkspace(): Promise<
	Omit<Workspace, 'features'> & { features: Features; detected: DetectedProviders }
> {
	const workspace = await getWorkspace();
	const detected = await detectProviders(workspace.workspaceRootDir);
	return {
		...workspace,
		features: { ...workspace.features, payments: detected.providers.payments !== undefined },
		detected
	};
}
