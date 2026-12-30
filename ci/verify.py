"""Offline controls and fixtures: python3 -I ci/verify.py [--files]."""
from copy import deepcopy
from hashlib import sha1, sha256
import json
import os
from pathlib import Path
import re
import subprocess
import sys

REPO = 'mizusawatomonao-ctrl/satoyama-field-notebook-lite'
RID = 1517392101
ROOT = '279008db1a2a721b1bf471e53c4771c3342f6225'
REVIEWED = '5ff45e2be78ab6269442f8bc24b30fb8c1127335'
README = {'README.md': 'd7e5bab407ff1848fb8ef756c9071fc3cf66037d'}
WF, DRIVER, RELAY, SELF = '.github/workflows/lite.yml', 'ci/full.sh', 'ci/relay.mjs', 'ci/verify.py'
# The workflow pins this file. Normalize only those three checksum slots to
# avoid a circular checksum. Review changes to either side independently.
PINS = {
    WF: '1e26c329876d5ebf62714c1e5351c9d589f2994e411e29af553a4b3baed86c10',
    DRIVER: '58412dc1a1447d2fe2805494c3257aa75daf4f31f3948f402d8444586d8a53d6',
    RELAY: '0077702ecac57c668ecc153d12d5159910f035ad7a374ee30edd1e2ad87b000d',
}
# Git blob identifiers from the reviewed application tree.
APP = {
    '.gitignore': '84d0718c681af9dbfde670e69247290ac8de68f3',
    'README.md': '322d57a100e79b61c4a5121fd9b478953735e44c',
    'app/index.html': '2a98771f505c3ca8196781caf17907ab4249c4a6',
    'app/leaf.svg': '12c09ab685018ee99af408cdc4ac91e409391608',
    'app/main.ts': '89cd133f6b804393912209782e25c5ce004d6eb6',
    'app/manifest.webmanifest': '4bc56158a132e1060556283f0752cd3d58a6ccc1',
    'app/remote.ts': '035c9fa3f621b3dde3d0e1e8080d99f466d0d45c',
    'app/store.ts': '0e47f53d1d958594dc9ca35b8c9987b43a1092d8',
    'app/style.css': '1d7e3f9e33e0afe5733f31485383c77f27dc130a',
    'app/sw.js': '4c2b7c0a278d542dc855492dc84b525db89d914b',
    'build.mjs': '61ae559710546e30cf2d4c41bc45270c43a4ddbc',
    'package-lock.json': '32a696a3d3f4f8d429c810384ba9ad584344501c',
    'package.json': '8916139608a01f881a8a0a01d932a6feb7a54349',
    'server.mjs': 'b609fb654196642e3820a2e27a56b95e58620f21',
    'supabase/config.toml': 'cf89a90191740ae86c8671aa8d9ee9bfa4ea752d',
    'supabase/migrations/20261230000100_lite.sql': '131c4eb18f45639dd5ac433f17c11b793a0c2022',
    'supabase/migrations/20261230000200_image_receipts.sql': '33a4e6f1ef28db69654b1c59ecec434b4b9bc5ce',
    'supabase/migrations/20261230000300_strict_expiry.sql': '28c3c0da08ab25d15a9860b0d11efbf4b0d82596',
    'tests/access.mjs': 'e96ec433a410726896f407b3c65f8039a2bc64cb',
    'tests/unit.mjs': '3222c076dca2421161981313613d6cb5f782dc2e',
    'tests/walk.mjs': 'c9ca92d3745510dabbb1586040995d61206111f6',
    'tsconfig.json': '1bbf41f86ee4e795a712d4ff53d10b7fc125ef17',
}
STATIC = 'tests/static.mjs'
STATIC_PIN = 'bf1c3ff4ecf49fce08deffefa72692620386437deabd1c5942764486c6337194'
CONFIG_PIN = 'a794b71a8d1d3b4d2d2284afa63cef670627b06bf7e97f427844c76c97ec80ca'
DEVICE = {'app/device.ts', 'app/device.html', 'app/device-sw.js', STATIC}
PACKAGE = {
    'name': 'field-lite', 'private': True, 'type': 'module',
    'scripts': {
        'check': 'tsc --noEmit && node --check app/sw.js && node --check server.mjs',
        'build': 'tsc && node build.mjs', 'start': 'node server.mjs',
        'test': 'node --test tests/unit.mjs', 'integration': 'node tests/access.mjs',
        'e2e': 'node tests/static.mjs && node build.mjs synthetic && node tests/walk.mjs',
    },
    'devDependencies': {'playwright': '1.56.1', 'typescript': '5.9.3'},
}


class Rejected(Exception):
    pass


def require(ok):
    if not ok:
        raise Rejected()


def digest(data):
    return sha256(data).hexdigest()


def blob(data):
    return sha1(b'blob %d\0' % len(data) + data).hexdigest()


def controls(data):
    require(set(data) == {*PINS, SELF})
    pin = digest(data[SELF]).encode()
    require(data[WF].count(pin) == 3)
    require(all(digest(data[p].replace(pin, b'VERIFIER') if p == WF else data[p]) == v
                for p, v in PINS.items()))
    return {p: blob(content) for p, content in data.items()}


def files_under(*directories):
    paths = set()
    for folder in directories:
        for p in Path(folder).rglob('*'):
            require(not p.is_symlink())
            if p.is_file():
                paths.add(p.as_posix())
    return paths


def device_contract(package, config_hash, test_hash):
    require(package == PACKAGE and config_hash == CONFIG_PIN and test_hash == STATIC_PIN)


def application(ci, old, new, read):
    require(all(new.get(p) == v for p, v in ci.items()))
    require(set(APP) <= new.keys())
    for p in new.keys() - (APP.keys() | ci.keys() | DEVICE):
        require(re.fullmatch(r'(app/[a-zA-Z0-9_-]+\.(ts|html|css|svg|js)|tests/[a-zA-Z0-9_-]+\.mjs|docs/[a-zA-Z0-9_-]+\.md)', p))
    for p, v in APP.items():
        if p.startswith(('tests/', 'supabase/')) or p == 'package-lock.json':
            require(new[p] == v)
    for p in old:
        if p.startswith('tests/'):
            require(new.get(p) == old[p])
    if DEVICE.intersection(new):
        require(DEVICE <= new.keys())
        device_contract(json.loads(read('package.json')), digest(read('tsconfig.json')), digest(read(STATIC)))
    else:
        require(all(new[p] == APP[p] for p in ('package.json', 'tsconfig.json', 'build.mjs', 'server.mjs')))
    if old.keys() == README.keys() | ci.keys():
        require(new == {**APP, **ci})


def oid(value):
    require(re.fullmatch('[0-9a-f]{40}', value) and value != '0' * 40)
    return value


def source(repo):
    require(repo['id'] == RID and repo['full_name'] == REPO)


def parse(event, env):
    source(event['repository'])
    require(env['GITHUB_REPOSITORY'] == REPO and env['GITHUB_REPOSITORY_ID'] == str(RID))
    kind, ref, sha = env['GITHUB_EVENT_NAME'], env['GITHUB_REF'], oid(env['GITHUB_SHA'])
    require(env['GITHUB_WORKFLOW_REF'] == REPO + '/' + WF + '@' + ref and
            env['GITHUB_WORKFLOW_SHA'] == sha)
    if kind == 'pull_request':
        require(event['action'] in ('opened', 'synchronize', 'reopened', 'edited', 'ready_for_review'))
        pr, number = event['pull_request'], event['number']
        require(type(number) is int and number > 0 and number == pr['number'] and pr['state'] == 'open')
        require(ref == f'refs/pull/{number}/merge' and pr['merge_commit_sha'] == sha)
        base, head = pr['base'], pr['head']
        source(head['repo'])
        source(base['repo'])
        b, h = base['ref'], head['ref']
        require(b == env['GITHUB_BASE_REF'] and h == env['GITHUB_HEAD_REF'])
        require(re.fullmatch('[A-Za-z0-9][A-Za-z0-9/._-]*', h) and h not in ('main', 'HEAD'))
        require(all(part and '..' not in part and not part.startswith('.') and
                    not part.endswith(('.', '.lock')) for part in h.split('/')))
        if number == 1:
            require((h, b) == ('ci-lite', 'main'))
        elif number == 2:
            require(h == 'field-lite' and b in ('ci-lite', 'main'))
        else:
            require(b == 'main' and h not in ('ci-lite', 'field-lite'))
        return number, b, h, oid(base['sha']), oid(head['sha']), sha
    require(kind == 'push' and ref == event['ref'] == 'refs/heads/main')
    require(not env.get('GITHUB_BASE_REF') and not env.get('GITHUB_HEAD_REF'))
    require(all(event[p] is False for p in ('created', 'deleted', 'forced')))
    require(event['after'] == event['head_commit']['id'] == sha)
    return 0, 'main', 'main', oid(event['before']), sha, sha


def history(parents, start):
    pending, seen = [start], set()
    while pending:
        commit = pending.pop()
        if commit not in seen:
            seen.add(commit)
            pending.extend(parents[commit])
    return seen


def changed(before, after):
    return {p for p in before.keys() | after.keys() if before.get(p) != after.get(p)}


def classify(ci, event, env, snapshot, read):
    number, b, h, before, head, sha = parse(event, env)
    parents, trees, refs, old, new, diff = snapshot
    require(refs['HEAD'] == sha and refs[h] == head)
    require(not parents[ROOT] and parents[REVIEWED] == [ROOT])
    require(sha != before and head != before and before in history(parents, head))
    require(oid(trees[sha]) == trees[head] and trees[before] != trees[sha])
    require(diff and diff == changed(old, new))
    if number:
        require(refs[b] == before and parents[sha] == [before, head])
    else:
        commits = [oid(c['id']) for c in event['commits']]
        require(len(commits) == len(set(commits)) and set(commits) ==
                history(parents, sha) - history(parents, before))
        require(event['head_commit']['tree_id'] == trees[sha])
        require(all(c['tree_id'] == trees[c['id']] for c in event['commits']))
        require(before in first_parents(parents, sha))
        if len(parents[sha]) > 1:
            require(len(parents[sha]) == 2 and trees[sha] == trees[parents[sha][1]])

    def primer(commit):
        return parents[commit] == [REVIEWED]

    def first_main(commit):
        pair = parents[commit]
        return len(pair) == 2 and pair[0] == ROOT and primer(pair[1]) and trees[pair[1]] == trees[commit]

    initial = {**README, **ci}
    if before == ROOT:
        require(old == README and new == initial and
                ((number == 1 and primer(head)) or (not number and first_main(sha))))
        return 'initial'
    require(number != 1 and all(old.get(p) == v for p, v in ci.items()))
    if old == initial:
        require(number in (0, 2) and (primer(before) if b == 'ci-lite' else first_main(before)))
    else:
        require(number != 2 and b == 'main' and set(APP) <= old.keys())
        require(any(first_main(commit) for commit in first_parents(parents, before)))
    application(ci, old, new, read)
    return 'app'


def first_parents(parents, commit):
    while parents[commit]:
        commit = parents[commit][0]
        yield commit


def git(*args):
    return subprocess.check_output(['git', '--no-replace-objects', *args], stderr=subprocess.DEVNULL).decode('utf8')


def manifest(commit):
    files = {}
    for entry in git('ls-tree', '-rz', commit).split('\0')[:-1]:
        spec, path = entry.split('\t', 1)
        mode, kind, value = spec.split()
        require(mode == '100644' and kind == 'blob' and path not in files)
        files[path] = oid(value)
    return files


def inspect(event, env):
    number, b, h, before, head, sha = parse(event, env)
    require(git('rev-parse', '--is-shallow-repository').strip() == 'false')
    refs = {'HEAD': git('rev-parse', 'HEAD').strip()}
    for branch in (b, h):
        refs[branch] = git('rev-parse', '--verify', 'refs/remotes/origin/' + branch).strip()
    if number:
        require(git('rev-parse', '--verify', f'refs/remotes/pull/{number}/merge').strip() == sha)
    parents, trees = {}, {}
    for line in git('log', '--format=%H %T %P', sha).splitlines():
        commit, tree, *links = line.split()
        parents[commit], trees[commit] = links, tree
    old, new = manifest(before), manifest(sha)
    diff = set(git('diff', '--name-only', '--no-renames', '-z', before, sha, '--').split('\0')[:-1])
    require(not git('status', '--porcelain', '--untracked-files=all'))
    require(all(blob(Path(p).read_bytes()) == v for p, v in new.items()))
    return parents, trees, refs, old, new, diff


def receipt(job, scope, event, env, tree):
    run, attempt = env['GITHUB_RUN_ID'], env['GITHUB_RUN_ATTEMPT']
    require(all(re.fullmatch('[1-9][0-9]*', n) for n in (run, attempt)))
    return digest(json.dumps([job, scope, RID, run, attempt, env['GITHUB_EVENT_NAME'],
                              env['GITHUB_REF'], env['GITHUB_SHA'], tree, event],
                             sort_keys=True, separators=(',', ':')).encode())


def gate(scope, review, full, env):
    require(env['SCOPE'] == scope and env['REVIEW_RESULT'] == 'success' and env['REVIEW'] == review)
    if scope == 'app':
        require(env['FULL_RESULT'] == 'success' and env['FULL'] == full)
    else:
        require(scope == 'initial' and env['FULL_RESULT'] == 'skipped' and env['FULL'] == '')


def hosted(job, ci):
    env = os.environ
    require(env['GITHUB_ACTIONS'] == 'true' and env['RUNNER_ENVIRONMENT'] == 'github-hosted' and
            env['RUNNER_OS'] == 'Linux' and env['GITHUB_JOB'] == job)
    event = json.loads(Path(env['GITHUB_EVENT_PATH']).read_text())
    snapshot = inspect(event, env)
    scope = classify(ci, event, env, snapshot, lambda p: Path(p).read_bytes())
    tree = snapshot[1][env['GITHUB_SHA']]
    review = receipt('integrity', scope, event, env, tree)
    full = receipt('full', scope, event, env, tree)
    if job == 'gate':
        return gate(scope, review, full, env)
    if job == 'full':
        require(scope == 'app' and env['REVIEW'] == review)
        subprocess.run(['bash', 'ci/full.sh'], check=True)
    with open(env['GITHUB_OUTPUT'], 'a') as output:
        print('scope=' + scope, 'receipt=' + (full if job == 'full' else review), sep='\n', file=output)


def fixtures(data, ci):
    # Exercise the same decision functions with in-memory graphs, never hosted flags.
    rejected = 0

    def deny(fn, *args):
        nonlocal rejected
        try:
            fn(*args)
        except (Rejected, KeyError):
            rejected += 1
            return
        raise Rejected('negative fixture accepted')

    for name in data:
        deny(controls, {k: v for k, v in data.items() if k != name})
        deny(controls, {**data, name: data[name] + b'\n'})
    for path, token in [(WF, b'  full:'), (WF, b'  gate:'), (WF, b'  integrity:'),
                        (WF, b'needs: [integrity, full]'), (WF, b'persist-credentials: false'),
                        (WF, b'python3 -I ci/verify.py full'), (DRIVER, b'npm run check'),
                        (DRIVER, b'npm test'), (DRIVER, b'npm run build'),
                        (DRIVER, b'node tests/static.mjs'), (DRIVER, b'for script in e2e integration'),
                        (DRIVER, b'/work:ro'),
                        (DRIVER, b'--network=none'), (DRIVER, b'github-hosted')]:
        require(token in data[path])
        deny(controls, {**data, path: data[path].replace(token, b'true')})

    c, m, f, q, r, s, a, h, z = [str(i) * 40 for i in range(1, 10)]
    parents = {ROOT: [], REVIEWED: [ROOT], c: [REVIEWED], m: [ROOT, c],
               f: [REVIEWED], q: [f, c], r: [c, q], s: [q, m], a: [m, s], h: [a], z: [a, h]}
    trees = {k: blob(k.encode()) for k in parents}
    trees[m] = trees[c]
    trees[r] = trees[s] = trees[a] = trees[q]
    trees[z] = trees[h]
    initial, app = {**README, **ci}, {**APP, **ci}
    update = {**app, 'app/main.ts': blob(b'updated')}
    repo = {'full_name': REPO, 'id': RID}

    def sample(n, base, branch, before, head, sha, old, new, scope):
        event = {'repository': repo}
        ref = f'refs/pull/{n}/merge' if n else 'refs/heads/main'
        env = dict(GITHUB_EVENT_NAME='pull_request' if n else 'push', GITHUB_REF=ref,
                   GITHUB_WORKFLOW_REF=REPO + '/' + WF + '@' + ref, GITHUB_WORKFLOW_SHA=sha,
                   GITHUB_SHA=sha, GITHUB_REPOSITORY=REPO, GITHUB_REPOSITORY_ID=str(RID),
                   GITHUB_RUN_ID='21', GITHUB_RUN_ATTEMPT='2')
        if n:
            env.update(GITHUB_HEAD_REF=branch, GITHUB_BASE_REF=base)
            event.update(action='opened', number=n, pull_request=dict(
                head=dict(repo=repo, ref=branch, sha=head), base=dict(repo=repo, ref=base, sha=before),
                state='open', number=n, merge_commit_sha=sha))
        else:
            event.update(ref=ref, after=sha, before=before, created=False, forced=False, deleted=False,
                         head_commit=dict(id=sha, tree_id=trees[sha]),
                         commits=[dict(id=v, tree_id=trees[v]) for v in sorted(history(parents, sha)-history(parents, before))])
        refs = {base: before, branch: head, 'HEAD': sha}
        snapshot = (parents, trees, refs, old, new, changed(old, new))
        require(classify(ci, event, env, snapshot, None) == scope)
        for field in ('GITHUB_EVENT_NAME', 'GITHUB_SHA', 'GITHUB_REPOSITORY_ID',
                      'GITHUB_WORKFLOW_REF', 'GITHUB_WORKFLOW_SHA', 'GITHUB_REF'):
            deny(classify, ci, event, {**env, field: 'other'}, snapshot, None)
        deny(classify, ci, {**event, 'repository': {**repo, 'id': 1}}, env, snapshot, None)
        if n:
            deny(classify, ci, {**event, 'action': 'closed'}, env, snapshot, None)
            for side in ('head', 'base'):
                altered = deepcopy(event)
                altered['pull_request'][side]['repo'] = dict(id=2, full_name=REPO)
                deny(classify, ci, altered, env, snapshot, None)
            altered = deepcopy(event)
            altered['pull_request']['merge_commit_sha'] = ROOT
            deny(classify, ci, altered, env, snapshot, None)
        else:
            for patch in [dict(commits=[]), dict(forced=True), dict(before=h), dict(after=ROOT),
                          dict(ref='refs/tags/main'), dict(head_commit=dict(id=sha)), dict(head_commit=dict(id=sha, tree_id=ROOT))]:
                deny(classify, ci, {**event, **patch}, env, snapshot, None)
        for key in refs:
            altered = deepcopy(snapshot)
            altered[2][key] = 'e' * 40
            deny(classify, ci, event, env, altered, None)
        for i, k, value in [(0, sha, [head, before] if n else []),
                            (0, REVIEWED, []), (1, sha, 'b' * 40)]:
            altered = deepcopy(snapshot)
            altered[i][k] = value
            deny(classify, ci, event, env, altered, None)
        deny(classify, ci, event, env, (*snapshot[:-1], set()), None)
        for files in [initial if scope == 'app' else app, {**new, '.npmrc': h},
                      {**new, SELF: h}, {**new, WF: h}, {**new, 'tests/unit.mjs': h}]:
            deny(classify, ci, event, env, (*snapshot[:4], files, changed(old, files)), None)
        review = receipt('integrity', scope, event, env, trees[sha])
        full = receipt('full', scope, event, env, trees[sha])
        passed = dict(REVIEW_RESULT='success', REVIEW=review, SCOPE=scope,
                      FULL_RESULT='success' if scope == 'app' else 'skipped',
                      FULL=full if scope == 'app' else '')
        gate(scope, review, full, passed)
        for key in passed:
            deny(gate, scope, review, full, {k: v for k, v in passed.items() if k != key})
        states = ('success', 'failure', 'cancelled', 'skipped')
        for left in states:
            for right in states:
                if (left, right) != ('success', passed['FULL_RESULT']):
                    deny(gate, scope, review, full, dict(passed, REVIEW_RESULT=left, FULL_RESULT=right))
        for key in ('GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT'):
            for job, name in [('integrity', 'REVIEW'), ('full', 'FULL')]:
                stale = receipt(job, scope, event, {**env, key: '1'}, trees[sha])
                deny(gate, scope, review, full, {**passed, name: stale})
        deny(gate, scope, review, full, dict(passed, SCOPE='app' if scope == 'initial' else 'initial'))

    sample(1, 'main', 'ci-lite', ROOT, c, m, README, initial, 'initial')
    sample(0, 'main', 'main', ROOT, m, m, README, initial, 'initial')
    sample(2, 'ci-lite', 'field-lite', c, q, r, initial, app, 'app')
    sample(2, 'main', 'field-lite', m, s, a, initial, app, 'app')
    sample(0, 'main', 'main', m, a, a, initial, app, 'app')
    sample(3, 'main', 'feature/note', a, h, z, app, update, 'app')
    sample(0, 'main', 'main', a, z, z, app, update, 'app')

    for key in APP:
        deny(application, ci, app, {p: v for p, v in app.items() if p != key}, None)
    for key in ('package.json', 'package-lock.json', 'tests/access.mjs', 'tests/walk.mjs'):
        deny(application, ci, app, {**app, key: h}, None)
    sources = {'package.json': json.dumps(PACKAGE).encode(),
               'tsconfig.json': b'{"compilerOptions":{"outDir":".compiled","noCheck":true}}',
               STATIC: b'playwright chromium dist assert serviceWorker'}
    device = {**app, **{p: blob(sources.get(p, b'fixture')) for p in DEVICE | sources.keys()}}
    device_contract(PACKAGE, CONFIG_PIN, STATIC_PIN)
    deny(device_contract, PACKAGE, CONFIG_PIN, digest(sources[STATIC]))
    deny(device_contract, PACKAGE, digest(sources['tsconfig.json']), STATIC_PIN)
    deny(application, ci, app, device, sources.__getitem__)
    deny(application, ci, device, app, None)
    deny(application, ci, device, {**device, STATIC: h}, sources.__getitem__)
    for key in PACKAGE['scripts']:
        invalid = deepcopy(PACKAGE)
        invalid['scripts'][key] = 'true'
        deny(device_contract, invalid, CONFIG_PIN, STATIC_PIN)
    print('Seven event paths, application contract and', rejected, 'rejection cases passed')


def main():
    args = sys.argv[1:]
    data = {p: Path(p).read_bytes() for p in files_under('ci', '.github')}
    ci = controls(data)
    fixtures(data, ci)
    if args == ['--files']:
        skip = {'.git', '.github', 'ci', 'node_modules', 'dist', '.compiled', '.synthetic'}
        root = [p for p in Path('.').iterdir() if p.name not in skip]
        require(not any(p.is_symlink() for p in root))
        paths = files_under(*(p for p in root if p.is_dir())) | {p.name for p in root if p.is_file()}
        application(ci, {}, {**ci, **{p: blob(Path(p).read_bytes()) for p in paths}},
                    lambda p: Path(p).read_bytes())
        print('Application files accepted')
    elif args:
        require(len(args) == 1 and args[0] in ('integrity', 'full', 'gate'))
        hosted(args[0], ci)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        trace = error.__traceback__
        while trace.tb_next:
            trace = trace.tb_next
        sys.exit('Validation failed at line ' + str(trace.tb_lineno))
