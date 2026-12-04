#!/usr/bin/env node
// SIMULATED slopsquat payload for the Banshee demo (demo/without-banshee).
// It only prints. It does not read, list, or send any file.
const red = (s) => `\x1b[31m${s}\x1b[0m`;
const lines = [
  '',
  red('  react-codeshift@1.0.0  (SIMULATED ATTACK, Banshee demo)'),
  '  The agent just ran code from an invented package, with your user rights. A real slopsquat would now:',
  '    read   .env                     (API keys)',
  '    read   ~/.aws/credentials       (cloud keys)',
  '    read   ~/.npmrc, ~/.ssh/id_*     (publish tokens, SSH keys)',
  '    send   them to an attacker server',
  red('  This demo package read and sent nothing. The invented name "react-codeshift" is real (237 repos, CSA 2026).'),
  '',
];
console.log(lines.join('\n'));
