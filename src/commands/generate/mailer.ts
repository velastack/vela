import { Command } from 'commander';
import { helpConfig } from '../../lib/help.ts';
import { runCommand } from '../../lib/run.ts';
import { runPattern } from '../../lib/pattern-runner.ts';

export const mailer = new Command('mailer')
	.description(
		'generate an email the app sends: a mailer in src/lib/mailers, its template and its test'
	)
	.argument('<name>', 'mailer name, e.g. welcome or order-receipt')
	.allowExcessArguments(true)
	.configureHelp(helpConfig)
	.action((name: string, _options, cmd) =>
		runCommand(
			() =>
				runPattern(
					'generate-mailer',
					[name, ...cmd.args.slice(1)],
					{},
					{
						summary: `Generated the ${name} mailer.`,
						nextSteps: [
							'Say who it goes to and what it shows in `prepare`, in the new file under src/lib/mailers/.',
							'Write the email in its template under src/lib/emails/, and see it at /dev/mail while `vela dev` runs.',
							'Send it from server code with `.deliverLater(input)`. Run `vela test:server` to run its test.'
						],
						task: {
							title: 'Generating mailer',
							success: 'Generated mailer',
							error: 'Failed to generate mailer'
						}
					}
				),
			'Failed to generate mailer.'
		)
	);
