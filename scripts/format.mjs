import { spawn } from 'node:child_process';

const targets = ['.', '--ignore-unknown'];

const write = process.argv.includes('--write');
const prettierMode = write ? '--write' : '--check';
const command = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const child = spawn(command, ['exec', 'prettier', prettierMode, ...targets], {
	stdio: 'inherit',
});

child.once('error', (error) => {
	console.error(error);
	process.exit(1);
});
child.once('exit', (code) => process.exit(code ?? 1));
