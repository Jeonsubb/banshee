import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { tokenize, splitCommands, parseSpec, extractFromCommand } from '../core/parse-command.js';
import { isValidName } from '../core/names.js';

/** @param {string} cmd @param {object} [opts] */
const names = (cmd, opts) => extractFromCommand(cmd, opts).map((r) => `${r.ecosystem}:${r.name}`);

test('tokenize: words, quotes, escapes, operators', () => {
  const words = (s) => tokenize(s).map((t) => (t.t === 'op' ? `<${t.v === '\n' ? '\\n' : t.v}>` : t.v));
  assert.deepEqual(words('npm  i   foo'), ['npm', 'i', 'foo']);
  assert.deepEqual(words("echo 'a b' \"c d\""), ['echo', 'a b', 'c d']);
  assert.deepEqual(words('echo "a \\" b"'), ['echo', 'a " b']);
  assert.deepEqual(words('echo a\\ b'), ['echo', 'a b']);
  assert.deepEqual(words('a && b || c; d | e & f'), ['a', '<&&>', 'b', '<||>', 'c', '<;>', 'd', '<|>', 'e', '<&>', 'f']);
  assert.deepEqual(words('a\nb'), ['a', '<\\n>', 'b']);
  assert.deepEqual(words('npm i \\\n  foo'), ['npm', 'i', 'foo']);
  assert.deepEqual(words('(a)'), ['<(>', 'a', '<)>']);
  assert.deepEqual(words("echo ''"), ['echo', '']);
});

test('tokenize: $(...) and backticks stay in one word', () => {
  const words = (s) => tokenize(s).filter((t) => t.t === 'word').map((t) => t.v);
  assert.deepEqual(words('echo $(a && b) c'), ['echo', '$(a && b)', 'c']);
  assert.deepEqual(words('echo `a; b` c'), ['echo', '`a; b`', 'c']);
  assert.deepEqual(words('echo "x $(a | b) y"'), ['echo', 'x $(a | b) y']);
  assert.deepEqual(words('echo $(a (b) c) d'), ['echo', '$(a (b) c)', 'd']);
});

test('tokenize: unterminated quotes and subshells end at end of input', () => {
  assert.deepEqual(tokenize("echo 'abc def"), [{ t: 'word', v: 'echo' }, { t: 'word', v: 'abc def' }]);
  assert.deepEqual(tokenize('echo "abc'), [{ t: 'word', v: 'echo' }, { t: 'word', v: 'abc' }]);
  assert.doesNotThrow(() => tokenize('echo $(abc'));
  assert.doesNotThrow(() => tokenize('echo `abc'));
  assert.doesNotThrow(() => tokenize('echo \\'));
});

test('tokenize: comments and redirections', () => {
  assert.deepEqual(tokenize('npm i foo # because').map((t) => t.v), ['npm', 'i', 'foo']);
  assert.deepEqual(tokenize('npm i foo 2>&1').map((t) => t.v), ['npm', 'i', 'foo', '2>&1']);
});

test('splitCommands drops empty commands', () => {
  assert.deepEqual(splitCommands(tokenize('a b && && c ; ; \n d')), [['a', 'b'], ['c'], ['d']]);
  assert.deepEqual(splitCommands(tokenize('')), []);
});

test('parseSpec: npm', () => {
  const cases = [
    ['react', 'react'],
    ['React@18.2.0', 'react'],
    ['lodash@latest', 'lodash'],
    ['@types/node', '@types/node'],
    ['@types/node@^20', '@types/node'],
    ['my-react@npm:react@18', 'react'],
    ['alias@npm:@scope/real@^1', '@scope/real'],
    ['npm:react', 'react'],
    ['user/repo', null],
    ['user/repo#main', null],
    ['./local', null],
    ['../local', null],
    ['/abs/path', null],
    ['~/pkg', null],
    ['-D', null],
    ['', null],
    ['https://example.com/a.tgz', null],
    ['http://example.com/a', null],
    ['git+https://github.com/a/b.git', null],
    ['git://github.com/a/b', null],
    ['github:user/repo', null],
    ['file:../x', null],
    ['link:../x', null],
    ['workspace:*', null],
    ['foo.tgz', null],
    ['foo.tar.gz', null],
    ['foo.zip', null],
    ['foo@file:../foo', null],
    ['foo@github:user/repo', null],
    ['foo@workspace:^', null],
    ['foo@git+ssh://git@github.com/a/b.git', null],
    ['$(echo x)', null],
    // a name that merely starts with "http" is a real package
    ['http-server', 'http-server'],
    ['httpx', 'httpx'],
  ];
  for (const [spec, want] of cases) assert.equal(parseSpec('npm', spec), want, `npm ${spec}`);
});

test('parseSpec: pypi', () => {
  const cases = [
    ['requests', 'requests'],
    ['Requests==2.31.0', 'requests'],
    ['requests>=2,<3', 'requests'],
    ['requests~=2.0', 'requests'],
    ['requests!=2.0', 'requests'],
    ['requests===2.0', 'requests'],
    ['requests<3', 'requests'],
    ['requests=2', 'requests'],
    ['requests[security,socks]>=2', 'requests'],
    ['huggingface_hub[cli]', 'huggingface-hub'],
    ['Foo.Bar_baz', 'foo-bar-baz'],
    ['requests ; python_version < "3.9"', 'requests'],
    ['requests>=2; sys_platform == "win32"', 'requests'],
    ['pkg @ https://example.com/pkg.whl', null],
    ['pkg @ file:///tmp/pkg', null],
    ['pkg@https://example.com/pkg.zip', null],
    ['./dist/pkg-1.0-py3-none-any.whl', null],
    ['pkg-1.0-py3-none-any.whl', null],
    ['pkg.tar.gz', null],
    ['git+https://github.com/a/b.git', null],
    ['-e', null],
    ['.', null],
    ['', null],
    ['${PKG}', null],
    ['httpx', 'httpx'],
  ];
  for (const [spec, want] of cases) assert.equal(parseSpec('pypi', spec), want, `pypi ${spec}`);
});

test('npm install forms', () => {
  assert.deepEqual(names('npm install react'), ['npm:react']);
  for (const verb of ['install', 'i', 'in', 'ins', 'inst', 'insta', 'instal', 'isnt', 'isnta', 'isntal', 'isntall', 'add']) {
    assert.deepEqual(names(`npm ${verb} left-pad`), ['npm:left-pad'], verb);
  }
  assert.deepEqual(names('npm i -D typescript @types/node'), ['npm:typescript', 'npm:@types/node']);
  assert.deepEqual(names('npm i --save-dev --save-exact foo@1.2.3 bar'), ['npm:foo', 'npm:bar']);
  assert.deepEqual(names('npm i'), []);
  assert.deepEqual(names('npm install'), []);
  assert.deepEqual(names('npm run build'), []);
  assert.deepEqual(names('npm uninstall foo'), []);
  assert.deepEqual(names('npm -g install foo'), ['npm:foo']);
  assert.deepEqual(names('npm i foo --registry https://r.example.com'), ['npm:foo']);
  assert.deepEqual(names('npm i --prefix ./sub foo'), ['npm:foo']);
  assert.deepEqual(names('npm i -w web foo'), ['npm:foo']);
  assert.deepEqual(names('npm i --workspace=web foo'), ['npm:foo']);
});

test('pnpm, yarn, bun', () => {
  assert.deepEqual(names('pnpm add foo'), ['npm:foo']);
  assert.deepEqual(names('pnpm install foo'), ['npm:foo']);
  assert.deepEqual(names('pnpm i foo'), ['npm:foo']);
  assert.deepEqual(names('pnpm add -w foo'), ['npm:foo']);
  assert.deepEqual(names('pnpm add --filter web foo'), ['npm:foo']);
  assert.deepEqual(names('pnpm install'), []);
  assert.deepEqual(names('yarn add foo bar@2'), ['npm:foo', 'npm:bar']);
  assert.deepEqual(names('yarn global add foo'), ['npm:foo']);
  assert.deepEqual(names('yarn install'), []);
  assert.deepEqual(names('yarn'), []);
  assert.deepEqual(names('bun add foo'), ['npm:foo']);
  assert.deepEqual(names('bun install foo'), ['npm:foo']);
  assert.deepEqual(names('bun i foo'), ['npm:foo']);
  assert.deepEqual(names('bun a foo'), ['npm:foo']);
  assert.deepEqual(names('bun run dev'), []);
});

test('npm executors: npx, npm exec, dlx, bunx', () => {
  assert.deepEqual(names('npx create-react-app my-app'), ['npm:create-react-app']);
  assert.deepEqual(names('npx -y cowsay hello world'), ['npm:cowsay']);
  assert.deepEqual(names('npx --yes foo@latest --flag bar'), ['npm:foo']);
  assert.deepEqual(names('npx -- foo'), ['npm:foo']);
  assert.deepEqual(names('npm exec foo -- --arg'), ['npm:foo']);
  assert.deepEqual(names('pnpm dlx foo bar'), ['npm:foo']);
  assert.deepEqual(names('yarn dlx foo'), ['npm:foo']);
  assert.deepEqual(names('bunx foo bar'), ['npm:foo']);
  // --package/-p name the packages; the positional is then the command to run
  assert.deepEqual(names('npx --package=typescript --package @scope/x tsc --init'), ['npm:typescript', 'npm:@scope/x']);
  assert.deepEqual(names('npx -p typescript tsc'), ['npm:typescript']);
  assert.deepEqual(names('npx -c "echo hi"'), []);
  assert.deepEqual(names('npx'), []);
  assert.deepEqual(names('npx ./local-script.js'), []);
  assert.deepEqual(names('npx github:user/repo'), []);
});

test('pip forms', () => {
  assert.deepEqual(names('pip install requests'), ['pypi:requests']);
  assert.deepEqual(names('pip3 install requests'), ['pypi:requests']);
  assert.deepEqual(names('pip3.12 install requests'), ['pypi:requests']);
  assert.deepEqual(names('/usr/bin/pip3 install requests'), ['pypi:requests']);
  assert.deepEqual(names('python -m pip install requests'), ['pypi:requests']);
  assert.deepEqual(names('python3.11 -m pip install -U requests'), ['pypi:requests']);
  assert.deepEqual(names('py -m pip install requests'), ['pypi:requests']);
  assert.deepEqual(names('python3 -u -m pip --quiet install requests'), ['pypi:requests']);
  assert.deepEqual(names('uv pip install requests httpx>=0.27'), ['pypi:requests', 'pypi:httpx']);
  assert.deepEqual(names('pip install "requests>=2" Flask[async]==3'), ['pypi:requests', 'pypi:flask']);
  assert.deepEqual(names('pip install -U --pre foo'), ['pypi:foo']);
  assert.deepEqual(names('pip install'), []);
  assert.deepEqual(names('pip list'), []);
  assert.deepEqual(names('pip uninstall requests'), []);
  assert.deepEqual(names('python script.py install requests'), []);
  assert.deepEqual(names('python -m venv .venv'), []);
});

test('pip value flags are not packages', () => {
  assert.deepEqual(names('pip install -e . foo'), ['pypi:foo']);
  assert.deepEqual(names('pip install --target ./lib foo'), ['pypi:foo']);
  assert.deepEqual(names('pip install -t ./lib foo'), ['pypi:foo']);
  assert.deepEqual(names('pip install --index-url https://x.example/simple foo'), ['pypi:foo']);
  assert.deepEqual(names('pip install -c constraints.txt foo'), ['pypi:foo']);
  assert.deepEqual(names('pip install --no-cache-dir --cache-dir /tmp/c foo'), ['pypi:foo']);
  assert.deepEqual(names('pip install --platform manylinux2014_x86_64 --only-binary=:all: foo'), ['pypi:foo']);
  assert.deepEqual(names('pip install --trusted-host pypi.example.com foo'), ['pypi:foo']);
  assert.deepEqual(names('pip install --requirement=none.txt foo'), ['pypi:foo']);
  assert.deepEqual(names('pip install -- foo'), ['pypi:foo']);
});

test('uv, poetry, pipx, uvx', () => {
  assert.deepEqual(names('uv add requests'), ['pypi:requests']);
  assert.deepEqual(names('uv add --dev pytest'), ['pypi:pytest']);
  assert.deepEqual(names('uv add --group lint ruff'), ['pypi:ruff']);
  assert.deepEqual(names('poetry add requests'), ['pypi:requests']);
  assert.deepEqual(names('poetry add --group dev pytest'), ['pypi:pytest']);
  assert.deepEqual(names('poetry add -G dev pytest'), ['pypi:pytest']);
  assert.deepEqual(names('pipx install black'), ['pypi:black']);
  assert.deepEqual(names('uv tool install ruff'), ['pypi:ruff']);
  assert.deepEqual(names('uv tool install --with mkdocs-material mkdocs'), ['pypi:mkdocs-material', 'pypi:mkdocs']);
  assert.deepEqual(names('pipx run black --check .'), ['pypi:black']);
  assert.deepEqual(names('uvx ruff@latest check .'), ['pypi:ruff']);
  assert.deepEqual(names('uvx --from httpie http GET example.com'), ['pypi:httpie']);
  assert.deepEqual(names('uvx --with requests ipython'), ['pypi:requests']);
  assert.deepEqual(names('uvx'), []);
  assert.deepEqual(names('uv run main.py'), []);
  assert.deepEqual(names('uv sync'), []);
  assert.deepEqual(names('poetry install'), []);
});

test('chains: every simple command is inspected', () => {
  assert.deepEqual(names('npm i a && pip install b'), ['npm:a', 'pypi:b']);
  assert.deepEqual(names('npm i a || pip install b; npm i c'), ['npm:a', 'pypi:b', 'npm:c']);
  assert.deepEqual(names('cd app | npm i a & pip install b'), ['npm:a', 'pypi:b']);
  assert.deepEqual(names('cd app\nnpm i a\npip install b'), ['npm:a', 'pypi:b']);
  assert.deepEqual(names('(cd app && npm i a)'), ['npm:a']);
  assert.deepEqual(names('npm i a\\\n  b'), ['npm:a', 'npm:b']);
  assert.deepEqual(names('echo "npm i fake"'), []);
  assert.deepEqual(names("echo 'a && npm i fake'"), []);
  assert.deepEqual(names('npm i a 2>&1 | tail -n 5'), ['npm:a']);
  assert.deepEqual(names('npm i a > out.log'), ['npm:a']);
  assert.deepEqual(names('npm i a # and b'), ['npm:a']);
  assert.deepEqual(names('if true; then npm i a; fi'), ['npm:a']);
});

test('wrappers and assignments', () => {
  assert.deepEqual(names('sudo npm i -g foo'), ['npm:foo']);
  assert.deepEqual(names('sudo -u deploy -H pip install foo'), ['pypi:foo']);
  assert.deepEqual(names('sudo -E env FOO=1 npm i foo'), ['npm:foo']);
  assert.deepEqual(names('FOO=1 BAR=2 npm i foo'), ['npm:foo']);
  assert.deepEqual(names('env -u X FOO=1 pip install foo'), ['pypi:foo']);
  assert.deepEqual(names('time npm i foo'), ['npm:foo']);
  assert.deepEqual(names('nohup npm i foo'), ['npm:foo']);
  assert.deepEqual(names('exec npm i foo'), ['npm:foo']);
  assert.deepEqual(names('command npm i foo'), ['npm:foo']);
  assert.deepEqual(names('noglob npm i foo'), ['npm:foo']);
});

test('bash -c and friends recurse into the string', () => {
  assert.deepEqual(names('bash -c "npm i a && pip install b"'), ['npm:a', 'pypi:b']);
  assert.deepEqual(names("sh -c 'pip install foo'"), ['pypi:foo']);
  assert.deepEqual(names('zsh -lc "npm i foo"'), ['npm:foo']);
  assert.deepEqual(names('sudo bash -c "npm i foo"'), ['npm:foo']);
  assert.deepEqual(names('bash -c "bash -c \\"npm i foo\\""'), ['npm:foo']);
  assert.deepEqual(names('bash script.sh'), []);
  assert.deepEqual(names('bash -c'), []);
});

test('skipped specs', () => {
  assert.deepEqual(names('npm i ./local ../other /abs file:../x link:../y workspace:* git+https://github.com/a/b.git https://x.example/a.tgz user/repo foo.tgz'), []);
  assert.deepEqual(names('pip install . ./pkg ../pkg git+https://github.com/a/b.git https://x.example/a.whl pkg.whl pkg.tar.gz pkg.zip'), []);
  assert.deepEqual(names('pip install "pkg @ https://x.example/pkg.zip" real'), ['pypi:real']);
  assert.deepEqual(names('yarn add github:user/repo real'), ['npm:real']);
});

test('refs carry raw, source, origin', () => {
  const cmd = 'npm i -D left-pad@1.3.0';
  assert.deepEqual(extractFromCommand(cmd), [{ ecosystem: 'npm', name: 'left-pad', raw: 'left-pad@1.3.0', source: 'command', origin: cmd }]);
  const nested = 'bash -c "pip install Foo_Bar"';
  assert.deepEqual(extractFromCommand(nested), [{ ecosystem: 'pypi', name: 'foo-bar', raw: 'Foo_Bar', source: 'command', origin: nested }]);
});

test('duplicates are removed, first wins', () => {
  assert.deepEqual(names('npm i a b a && npm i b c'), ['npm:a', 'npm:b', 'npm:c']);
  assert.deepEqual(names('pip install Foo_Bar foo-bar foo.bar'), ['pypi:foo-bar']);
  assert.deepEqual(names('npm i a && pip install a'), ['npm:a', 'pypi:a']);
});

test('-r reads the requirements file when a reader is given', () => {
  const files = { 'requirements.txt': 'requests==2.0\n# c\n-e .\nflask # web\n', 'dev/req.txt': 'pytest\n' };
  const reads = [];
  const readFile = (p) => {
    reads.push(p);
    return files[p] ?? null;
  };
  const refs = extractFromCommand('pip install -r requirements.txt extra', { readFile, cwd: '/proj' });
  assert.deepEqual(refs.map((r) => r.name), ['extra', 'requests', 'flask']);
  assert.deepEqual(refs.filter((r) => r.name !== 'extra').map((r) => r.origin), ['requirements.txt', 'requirements.txt']);
  assert.deepEqual(reads, ['requirements.txt']);
  assert.deepEqual(names('pip install --requirement dev/req.txt', { readFile }), ['pypi:pytest']);
  assert.deepEqual(names('pip install --requirement=dev/req.txt', { readFile }), ['pypi:pytest']);
  assert.deepEqual(names('pip install -rdev/req.txt', { readFile }), ['pypi:pytest']);
  assert.deepEqual(names('pip install -r missing.txt', { readFile }), []);
  assert.deepEqual(names('pip install -r requirements.txt'), []); // no reader
  assert.deepEqual(names('pip install -r requirements.txt', { readFile: () => { throw new Error('boom'); } }), []);
  assert.deepEqual(names('uv pip install -r dev/req.txt', { readFile }), ['pypi:pytest']);
});

test('private index flags mark refs', () => {
  const flagged = (cmd) => extractFromCommand(cmd).map((r) => r.privateIndex === true);
  assert.deepEqual(flagged('pip install -i https://x.example/simple foo'), [true]);
  assert.deepEqual(flagged('pip install --index-url https://x.example/simple foo'), [true]);
  assert.deepEqual(flagged('pip install --index-url=https://x.example/simple foo'), [true]);
  assert.deepEqual(flagged('pip install --extra-index-url https://x.example/simple foo'), [true]);
  assert.deepEqual(flagged('pip install -ihttps://x.example/simple foo'), [true]);
  assert.deepEqual(flagged('npm i --registry https://x.example foo'), [true]);
  assert.deepEqual(flagged('npm --registry=https://x.example i foo'), [true]);
  assert.deepEqual(flagged('pip install foo'), [false]);
  assert.deepEqual(flagged('npm i foo'), [false]);
  assert.deepEqual(flagged('pip install -i https://x.example/simple foo && pip install bar'), [true, false]);
  assert.ok(!('privateIndex' in extractFromCommand('npm i foo')[0]));
  const viaFile = extractFromCommand('pip install --extra-index-url https://x.example/simple -r r.txt', { readFile: () => 'internal-pkg\n' });
  assert.equal(viaFile[0].privateIndex, true);
});

test('never throws on awkward input', () => {
  for (const s of ['', ' ', '\n', '&&', '((((', "'", '"', '`', '$(', '\\', 'npm', 'npm i', 'pip install -r', 'pip install --', 'bash -c', 'sudo', 'env -u', 'uv tool', 'python -m']) {
    assert.doesNotThrow(() => extractFromCommand(s), JSON.stringify(s));
  }
  for (const v of [undefined, null, 5, {}, []]) assert.deepEqual(extractFromCommand(/** @type {any} */ (v)), []);
});

test('PBT: extractFromCommand never throws; every name is valid', () => {
  const fragment = fc.oneof(
    fc.string({ maxLength: 20 }),
    fc.constantFrom('npm', 'i', 'install', 'add', 'pip', 'pip3', 'python', '-m', 'uv', 'pipx', 'run', 'npx', 'dlx', 'bash', '-c', '&&', '||', ';', '|', '&', '\n', '"', "'", '`', '$(', ')', '\\', '-r', '--', '-e', '-p', '@', '/', '[', ']', '=', 'sudo', 'env', 'FOO=1'),
  );
  const cmd = fc.array(fragment, { maxLength: 14 }).chain((parts) => fc.constantFrom(' ', '', '\t').map((sep) => parts.join(sep)));
  fc.assert(
    fc.property(fc.oneof(fc.string({ maxLength: 80 }), cmd), (s) => {
      const refs = extractFromCommand(s, { readFile: () => 'foo\nBar_baz\n' });
      return refs.every((r) => isValidName(r.ecosystem, r.name) && r.name === r.name.toLowerCase());
    }),
    { numRuns: 1500 },
  );
});

test('PBT: reordering boolean flags does not change the result', () => {
  const npmPkgs = ['left-pad', 'react@18', '@scope/pkg', 'a.b'];
  const pyPkgs = ['requests>=2', 'Flask[async]', 'a_b.c', 'left-pad'];
  const cases = [
    { head: 'npm install', flags: ['-D', '--save-dev', '-g', '-q'], pkgs: npmPkgs },
    { head: 'pnpm add', flags: ['-D', '--save-dev', '-g', '-q'], pkgs: npmPkgs },
    { head: 'yarn add', flags: ['-D', '-q'], pkgs: npmPkgs },
    { head: 'pip install', flags: ['-U', '-q', '--no-deps'], pkgs: pyPkgs },
    { head: 'uv pip install', flags: ['-U', '-q'], pkgs: pyPkgs },
  ];
  const permutation = fc.shuffledSubarray(/** @type {number[]} */ ([0, 1, 2, 3]), { minLength: 4, maxLength: 4 });
  fc.assert(
    fc.property(fc.constantFrom(...cases), fc.array(fc.nat(3), { minLength: 1, maxLength: 4 }), permutation, permutation, (c, picks, p1, p2) => {
      const ps = picks.map((k) => c.pkgs[k]);
      const order = (/** @type {number[]} */ p) => p.filter((i) => i < c.flags.length).map((i) => c.flags[i]);
      const base = names(`${c.head} ${c.flags.join(' ')} ${ps.join(' ')}`);
      const reordered = names(`${c.head} ${order(p1).join(' ')} ${ps.join(' ')}`);
      const trailing = names(`${c.head} ${ps.join(' ')} ${order(p2).join(' ')}`);
      assert.ok(base.length > 0);
      assert.deepEqual(reordered, base);
      assert.deepEqual(trailing, base);
    }),
    { numRuns: 300 },
  );
});
