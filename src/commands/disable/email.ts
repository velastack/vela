import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { Command } from 'commander';
import * as p from '@clack/prompts';
import pc from 'picocolors';
import { helpConfig } from '../../lib/help.ts';
import { runCommand } from '../../lib/run.ts';
import { addEnvTargetOptions, applyChange, withEnvScope } from '../../lib/env-command.ts';
import { applyLocalEnvChange } from '../../lib/local-env.ts';
import { isInteractive } from '../../lib/providers.ts';
import { runPattern } from '../../lib/pattern-runner.ts';
import { EMAIL_WIRING, findWorkspaceRoot } from '../../lib/workspace.ts';
import {
	EMAIL_ENV_KEYS,
	removeLocalEmailEnv,
	removeRemoteEmailEnv
} from '../../lib/email-settings.ts';

/**
 * Whether a run removes the code (the `disable-email` pattern) as well as the
 * settings: a local run in a project that has it, unless `--no-code`. A
 * deployed target has only settings to remove.
 */
export function removesCode(input: { target: string; hasCode: boolean; code?: boolean }): boolean {
	return input.target === 'local' && input.hasCode && input.code !== false;
}

/** What a project with teams has, as the patterns see it. */
const TEAM_PAGES = 'src/routes/(app)/teams';

/** Added to the confirmation in a project with teams. */
const TEAMS_CONFIRMATION =
	' Team invitations go back to being accepted by signing in: the invite email, the link in it and the resend button are removed, and the team pages are rewritten.';

/**
 * The reverse of `vela enable email`: the code goes through the
 * `disable-email` pattern, and the variables are unset here. `.env.example`
 * keeps the names, which are harmless empty and say what the project can be
 * given.
 */
export const email = addEnvTargetOptions(
	new Command('email')
		.description(
			'remove outgoing email: the code (mailers, templates, previews, tests) and the PB_SMTP_* settings in .env; with -t, the settings of a deployed target only'
		)
		.option('--no-code', "remove the settings only, and leave the project's files alone")
		.option('-y, --yes', 'skip confirmation prompt')
		.configureHelp(helpConfig)
).action((raw: { yes?: boolean; target?: string; code?: boolean }) =>
	runCommand(async () => {
		const target = raw.target?.trim() || 'local';
		const root = findWorkspaceRoot();
		const code = removesCode({
			target,
			hasCode: root !== null && fs.existsSync(path.join(root, EMAIL_WIRING)),
			code: raw.code
		});
		const teams = code && root !== null && fs.existsSync(path.join(root, TEAM_PAGES));

		if (!raw.yes) {
			if (!isInteractive()) {
				throw new Error(
					`There is no terminal to confirm on. Pass ${pc.cyan('--yes')} to remove ${code ? 'email' : 'the email settings'} from ${target}.`
				);
			}
			const ok = await p.confirm({
				message: code
					? `Disable email? Deletes every mailer and template (src/lib/mailers, src/lib/emails), the mail code, its previews and tests, and removes ${EMAIL_ENV_KEYS.join(', ')} from .env. PocketBase goes back to its own auth emails, and stops sending through SMTP.${teams ? TEAMS_CONFIRMATION : ''}`
					: `Remove ${EMAIL_ENV_KEYS.join(', ')} from ${target}? PocketBase stops sending email through SMTP.`,
				initialValue: false
			});
			if (p.isCancel(ok) || !ok) {
				p.cancel('Operation cancelled.');
				process.exit(0);
			}
		}

		if (code) {
			await runPattern(
				'disable-email',
				[],
				{ destructive: true },
				{
					summary: 'Disabled email.',
					nextSteps: [
						'Code that imported a mailer no longer compiles: take the calls out, then run `npm run check`.',
						'The workflow runtime stays. `vela enable email` adds email again.'
					],
					task: {
						title: 'Disabling email',
						success: 'Disabled email',
						error: 'Failed to disable email'
					}
				}
			);
		}

		await withEnvScope(
			{ ...raw, target },
			{
				local: async (ctx) => {
					const removed = removeLocalEmailEnv(ctx.workspaceRootDir);
					if (!report(removed, 'local')) return;
					await applyLocalEnvChange(ctx, removed);
				},
				instance: async (ctx) => {
					const removed = await removeRemoteEmailEnv(ctx.session, ctx.files);
					if (!report(removed, ctx.targetName)) return;
					await applyChange(ctx.workspaceRootDir, ctx, removed);
				},
				layer: async (ctx) => {
					const removed = await removeRemoteEmailEnv(ctx.session, ctx.files);
					if (!report(removed, `${ctx.layer}, ${ctx.server}`)) return;
					await applyChange(ctx.workspaceRootDir, ctx, removed);
				}
			},
			{ label: 'disable email' }
		);
	}, 'Failed to turn email off.')
);

function report(removed: string[], where: string): boolean {
	if (removed.length === 0) {
		p.log.info(`No email settings are set ${pc.dim(`(${where})`)} — nothing to remove.`);
		return false;
	}
	p.log.success(`Removed ${removed.join(', ')} ${pc.dim(`(${where})`)}`);
	return true;
}
