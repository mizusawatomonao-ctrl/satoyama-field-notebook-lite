"""Offline controls and fixtures: python3 -I ci/verify.py [--files]."""
from copy import deepcopy
from hashlib import sha1, sha256
import ast
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from urllib.request import urlopen

REPO = 'mizusawatomonao-ctrl/satoyama-field-notebook-lite'
RID = 1517392101
ROOT = '279008db1a2a721b1bf471e53c4771c3342f6225'
REVIEWED = '5ff45e2be78ab6269442f8bc24b30fb8c1127335'
README = {'README.md': 'd7e5bab407ff1848fb8ef756c9071fc3cf66037d'}
WF, DRIVER, RELAY, SELF = '.github/workflows/lite.yml', 'ci/full.sh', 'ci/relay.mjs', 'ci/verify.py'
# The workflow pins this file. Normalize only those three checksum slots to
# avoid a circular checksum. Review changes to either side independently.
PINS = {
    'ci/b1-quality.mjs': 'cd78a691f6df9749d307a622ba5b58d143c98b6b8c7d1463d6b84880fc728913',
    'ci/b1-regression/loopback.mjs': 'b89155e31c4ad6c2e9a43f58432b7c3089a2c3696ff103d47ffd095e1295cea0',
    'ci/b1-regression/tests/browser.mjs': '50db8498701ea10c916e1a36a05b78fdb779a3b1d8818450ac11e0b90f6b21a2',
    'ci/b1-regression/tests/purge.mjs': '7f61111d9172b2bd838eb75180356f5c42f1c9b4230b2d9796f1a924c75d4859',
    'ci/b1-regression/unit.mjs': 'ff42260af6ddd1bb1083b61fabdd4a8dcccf08daa6a2d9bb662ed476b452c204',
    'ci/b1-regression/fixtures.mjs': '23442e13bed75814bd1dc0570e2bac644e52675d7e5a127b5d78e4f4452c2434',
    WF: 'efb60a9629a838a3bb1f73a6e7c85367eddf122ce78804e915cc64232459a3e8',
    DRIVER: '1c93ace6e15b8677b3444912a9b7f612fb53619f244e6976ebee3d1f0e9f4b55',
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
DEVICE = {'app/device.ts', 'app/device.html', 'app/device-sw.js', STATIC, 'tests/discard.mjs'}
LEGACY_CONTROLS = {WF, SELF, DRIVER, RELAY}
ORDER = (WF, SELF, DRIVER, RELAY, *(path for path in PINS if path.startswith('ci/b1-')))
# The first migration can include a previously reviewed verifier in its history.
# This is its content pin, used only for intermediate trees during migration.
MIGRATION_INTERMEDIATE = 'cc541d1e6ccd8342adb1c1da7e31f526e73e8a233dfcff5a4d951936e9751a20'
PR_ACTIONS = ('opened', 'synchronize', 'reopened', 'edited', 'ready_for_review')
PUBLISHED = '2e3aac036dc10c80540b6ee56fb92f34c34f2796'
CHECKPOINT = 'ec9e54cb2788ab637cc9ea23758ceea51e8b89d8'
TIP = '96327c8c6907c0d8389d167842ea429e5a9da20d'
PREVIOUS = 'fb18af898165413a4b675d1abac13a32e26091f6'
FIELD = 'a5020260cf652f8f8c2365bfea102a050885b117'
# Tree IDs bind every intermediate path, mode and blob to its reviewed version.
ANCHORS = {
    TIP: '7c5bfa509b06368a9ffdd65c117c41c5a3cdaced',
    PREVIOUS: 'f9e7b512f1b98fe4eec0cd50599a8f71f9d34c9f',
    CHECKPOINT: '91a710890282b5e13b65ae68a95da0441a651812',
    ROOT: '1d4069d533048a11bceff8ba61a8ee48da2efde5',
    REVIEWED: '34f7f626eb4824293ddc69ebd83d595d23191697',
    PUBLISHED: '207078f4fdb0c5200fa38879d805142153926528',
}
# Toolchain and synthetic fixture changes require separate control review.
B1_TOOL_PINS = {
    '.gitattributes': '5798a9215000f63390be81cd07ea4caceede0838',
    '.gitignore': '0fa91ff714db4430dd1875bb693e7142f65fbedb',
    'build.mjs': 'c84ff437fe0d9007ee2ea0949e4c71f19fbbbe5f',
    'loopback.mjs': 'cde9fe79122ffe40199de763fa44951738b6aa54',
    'package-lock.json': '433f4fa57affb25da904de8ef92c81684ed59e7f',
    'package.json': 'eb4a3eac2c4f3be7ce25423d17ee628bc1344360',
    'start.mjs': '002d8b772f6edd1e4a112dfdcfcc95683311696e',
    'tests/sample/input/a.png': '9b306e5990e2c7f6e0b5c0aaaccb130fecb4fec3',
    'tests/sample/input/b.png': 'bc4cbace8955a0a5a2d7b76fdd70193b7e20165b',
    'tests/sample/input/c.webm': '7445fae2491cfa9800dbb1b28bec99c0ccd14a57',
    'tsconfig.json': 'ffb1dea43a791282c8186df6de30e9b439089fd0',
}
B1_PRODUCT = {'app/device-sw.js', 'app/device.html', 'app/device.ts', 'app/leaf.svg',
              'app/manifest.webmanifest', 'app/style.css', 'app/vault.ts'}
B1_TESTS = {'tests/all.mjs', 'tests/browser.mjs', 'tests/purge.mjs'}
B1_FEATURE = 'tests/features.mjs'
B1_REQUIRED = B1_TOOL_PINS.keys() | B1_PRODUCT | B1_TESTS | {'README.md'}
ACTIVE_SCOPES = ('b1', 'controls', 'docs')
PROVIDER_APP = 15368
BRIDGE = '4f2c2f6f5f8ac45a1b3c1b258841ee941243748a'
DOCUMENTS = {
    'README.md', 'README.ja.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md',
    'CONTRIBUTING.md', 'SECURITY.md', 'CHANGELOG.md',
    'docs/installation.md', 'docs/installation.ja.md',
    'licenses/Apache-2.0.txt', 'licenses/MIT.txt',
}
DEVICE_PACKAGE = 'bdcb820eee0b2a5fed88c69f99fe49eb092004e6'
DISCARD = 'tests/discard.mjs'
DISCARD_PIN = 'be0c145861a778cfb21b93db491b440bce58c36e428e0a2d5c66a7eda84184e1'
# After independent review, a CI release may stage a successor for a
# mandatory suite. Change tests separately, then retire the old pin.
SUITES = {p: v for p, v in APP.items() if p.startswith('tests/')}
SUITES.update({STATIC: '9b8e9ecf1c3038728a51931e4720b9faaefb659c',
               DISCARD: 'd5e30b979d1a563caf4f020110d0de090cd71540'})
ORIGINAL_LENGTH = {
    'tests/access.mjs': 13694, 'tests/unit.mjs': 1938, 'tests/walk.mjs': 21226,
    STATIC: 15401, DISCARD: 13856,
}
TEST_UPDATES = {}  # path -> (Git blob ID, SHA-256)
EXTRA_PINS = {}  # optional additional blob checks, never a replacement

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


def require(ok, code):
    if not ok:
        raise Rejected(code)


def digest(data):
    return sha256(data).hexdigest()


def blob(data):
    return sha1(b'blob %d\0' % len(data) + data).hexdigest()


def controls(data):
    require(set(data) == {*PINS, SELF}, 'control-set')
    pin = digest(data[SELF]).encode()
    require(data[WF].count(pin) == 3, 'verifier-pin')
    require(all(digest(data[p].replace(pin, b'VERIFIER') if p == WF else data[p]) == v
                for p, v in PINS.items()), 'control-pin')
    return {p: blob(content) for p, content in data.items()}


def files_under(*directories):
    paths = set()
    for folder in directories:
        require(not Path(folder).is_symlink(), 'directory-link')
        for p in Path(folder).rglob('*'):
            require(not p.is_symlink(), 'path-link')
            if p.is_file():
                paths.add(p.as_posix())
    return paths


def device_contract(package, config_hash, test_hash, expected=STATIC_PIN):
    require(json.dumps(package, sort_keys=True) == json.dumps(PACKAGE, sort_keys=True), 'package-contract')
    require(config_hash == CONFIG_PIN and test_hash == expected, 'device-pins')


def suite_pin(path, value, expected):
    if value != SUITES[path]:
        require(path in TEST_UPDATES and value == TEST_UPDATES[path][0], 'suite-pin')
        return TEST_UPDATES[path][1]
    return expected


def keep_suite(path, data):
    # Keep the tested executable prefix intact. A reviewed extension may add
    # simple assertions about bindings, but cannot add control flow or imports.
    size = ORIGINAL_LENGTH[path]
    require(blob(data[:size]) == SUITES[path], 'suite-prefix')
    suffix = data[size:]
    require(suffix and re.fullmatch(
        rb'(?:\n|(?:assert\.equal|equal)\(typeof [A-Za-z_$][A-Za-z0-9_$]*, "(?:function|object|string|number)"\);\n)+',
        suffix), 'suite-extension')


def additional_checks(new):
    # Reviewed implications can be appended, never replaced.
    pass


def split_checks(src):
    # Treat proposed Python as data. Only this exact statement form can
    # extend the verifier, with distinct paths and no dynamic expressions.
    marker = b'\ndef additional_checks(new):\n    # Reviewed implications can be appended, never replaced.\n    pass\n'
    require(src.count(marker) == 1, 'extension-site')
    left, rest = src.split(marker)
    lines, sep, right = rest.partition(b'\n\ndef split_checks(src):')
    require(sep and (not lines or lines.endswith(b'\n')), 'extension-boundary')
    checks = lines.splitlines(keepends=True)
    for line in checks:
        rule = re.fullmatch(
            rb"    require\('(app/[A-Za-z0-9_-]+\.(?:ts|html|js|css|svg))' not in new or "
            rb"'(app/[A-Za-z0-9_-]+\.(?:ts|html|js|css|svg))' in new, 'required-companion'\)\n", line)
        require(rule and rule[1] != rule[2], 'extension-form')
    require(len(set(checks)) == len(checks), 'duplicate-extension')
    return left + marker + sep + right, checks


def check_increment(previous, current):
    # Between the fixed starting point and the reviewed tip, allow multiple
    # ordinary commits only if all intermediate bytes survive the series.
    for files in (previous, current):
        require(set(files) == README.keys() | set(ORDER) and files['README.md'] == README['README.md']
                and files[RELAY] == BRIDGE, 'increment-files')
        controls(control_bytes(files))
    require(changed(previous, current) == {WF, SELF}, 'increment-delta')
    left, old = split_checks(read_blob(previous[SELF]))
    right, new = split_checks(read_blob(current[SELF]))
    require(left == right and len(old) < len(new) and new[:len(old)] == old, 'increment-content')


def application(ci, old, new, read):
    additional_checks(new)
    require(all(new.get(p) == v for p, v in ci.items()), 'control-version')
    require(set(APP) <= new.keys(), 'missing-app')
    require(all(new.get(p) == value for p, value in EXTRA_PINS.items()), 'extra-pin')
    for p in new.keys() - (APP.keys() | ci.keys() | DEVICE | DOCUMENTS):
        require(re.fullmatch(r'app/[a-zA-Z0-9_-]+\.(ts|html|css|svg|js)', p), 'unknown-path')
    for p, v in APP.items():
        if p.startswith('supabase/') or p == 'package-lock.json':
            require(new[p] == v, 'locked-input')
    for p in DOCUMENTS & new.keys():
        if new[p] != APP.get(p):
            content = read(p)
            require(blob(content) == new[p] and content.strip() and b'\0' not in content, 'document-content')
            require(not content.decode('utf-8-sig').lstrip().startswith('#!'), 'document-format')
    if old:
        delta = changed(old, new)
        if old.keys() == README.keys() | ci.keys():
            require(new == {**APP, **ci}, 'first-application')
        else:
            require(old.keys() <= new.keys(), 'removed-path')
            if delta & DOCUMENTS:
                require(delta <= DOCUMENTS, 'mixed-documents')
            if delta & SUITES.keys() & old.keys():
                require(delta <= SUITES.keys(), 'mixed-suites')
    for p in SUITES.keys() & new.keys():
        if new[p] != SUITES[p]:
            pin = suite_pin(p, new[p], None)
            data = read(p)
            require(blob(data) == new[p] and digest(data) == pin, 'test-digest')
            keep_suite(p, data)
        if p in old and new[p] != old[p]:
            require(old[p] == SUITES[p] and p in TEST_UPDATES and new[p] == TEST_UPDATES[p][0], 'suite-change')
    if DEVICE.intersection(new):
        require(DEVICE <= new.keys() and new['package.json'] == DEVICE_PACKAGE, 'device-files')
        device_contract(json.loads(read('package.json')), digest(read('tsconfig.json')),
                        digest(read(STATIC)), suite_pin(STATIC, new[STATIC], STATIC_PIN))
        require(digest(read(DISCARD)) == suite_pin(DISCARD, new[DISCARD], DISCARD_PIN), 'discard-suite')
    else:
        require(all(new[p] == APP[p] for p in ('package.json', 'tsconfig.json', 'build.mjs', 'server.mjs')), 'build-inputs')


def preserve(left, right):
    # Compare inert source. Keep the execution wiring and retained checks.
    require(left[1:] == right[1:], 'execution-wiring')

    def policy(src):
        module = ast.parse(src)
        rules = {}
        for item in module.body:
            if isinstance(item, ast.Assign) and len(item.targets) == 1:
                name = item.targets[0]
                if isinstance(name, ast.Name) and name.id in ('TEST_UPDATES', 'EXTRA_PINS'):
                    require(name.id not in rules, 'duplicate-rule')
                    rules[name.id] = ast.literal_eval(item.value)
                    require(type(rules[name.id]) is dict, 'rule-map')
                    item.value = ast.Dict(keys=[], values=[])
        require(set(rules) == {'TEST_UPDATES', 'EXTRA_PINS'}, 'rule-set')
        return ast.dump(module), rules

    before, prior_checks = split_checks(left[0])
    after, next_checks = split_checks(right[0])
    require(next_checks[:len(prior_checks)] == prior_checks, 'retained-logic')
    old_code, old_rules = policy(before)
    code, rules = policy(after)
    require(old_code == code, 'verifier-logic')
    for name, previous in old_rules.items():
        require(all(rules[name].get(k) == v for k, v in previous.items()), 'retained-check')
    for path, pair in rules['TEST_UPDATES'].items():
        require(path in SUITES and type(pair) is tuple and len(pair) == 2, 'suite-plan')
        oid(pair[0])
        require(re.fullmatch('[0-9a-f]{64}', pair[1]), 'suite-hash')
    for path, value in rules['EXTRA_PINS'].items():
        require(path in APP or path in DEVICE or path in B1_REQUIRED, 'extra-path')
        oid(value)


def read_blob(value):
    return subprocess.check_output(['git', '--no-replace-objects', 'cat-file', 'blob', oid(value)],
                                   stderr=subprocess.DEVNULL)


def control_bytes(files):
    return {p: read_blob(files[p]) for p in ORDER}


def prior(event, env, target):
    # Called from the trusted base. Candidate Python is inspected as data.
    snapshot = inspect(target)
    old, new = snapshot[3:5]
    require(controls(control_bytes(old))[SELF] == old[SELF], 'prior-controls')
    require(set(ORDER) <= new.keys(), 'control-set')
    candidate = {p: new[p] for p in ORDER}
    require(classify(candidate, event, env, snapshot, lambda p: Path(p).read_bytes(), target=target)
            in ACTIVE_SCOPES, 'prior-scope')


def oid(value):
    require(isinstance(value, str) and re.fullmatch('[0-9a-f]{40}', value)
            and value != '0' * 40, 'object-format')
    return value


def source(repo):
    require(repo['id'] == RID and repo['full_name'] == REPO, 'repository')


def parse(event, env, historical=False):
    source(event['repository'])
    require(env['GITHUB_REPOSITORY'] == REPO and env['GITHUB_REPOSITORY_ID'] == str(RID), 'runner-repository')
    kind, ref, sha = env['GITHUB_EVENT_NAME'], env['GITHUB_REF'], oid(env['GITHUB_SHA'])
    require(env['GITHUB_WORKFLOW_REF'] == REPO + '/' + WF + '@' + ref, 'workflow-ref')
    require(env['GITHUB_WORKFLOW_SHA'] == sha, 'workflow-target')
    if kind == 'pull_request':
        require(event['action'] in PR_ACTIONS, 'pr-action')
        pr, number = event['pull_request'], event['number']
        require(type(number) is int and number > 0 and number == pr['number'] and pr['state'] == 'open', 'pr-identity')
        require(ref == f'refs/pull/{number}/merge', 'pr-ref')
        require('merge_commit_sha' in pr, 'merge-field-missing')
        advertised = pr['merge_commit_sha']
        # Notifications never select a revision. Corroborate differing hints
        # after validating the target, using the public refs and commit object.
        require(advertised is None or isinstance(advertised, str)
                and re.fullmatch('[0-9a-f]{40}', advertised)
                and advertised != '0' * 40, 'merge-format')
        base, head = pr['base'], pr['head']
        if 'after' in event:
            require(event['after'] == head['sha'], 'sync-head')
        source(head['repo'])
        source(base['repo'])
        b, h = base['ref'], head['ref']
        require(b == env['GITHUB_BASE_REF'] and h == env['GITHUB_HEAD_REF'], 'pr-branches')
        require(re.fullmatch('[A-Za-z0-9][A-Za-z0-9/._-]*', h) and h not in ('main', 'HEAD'), 'head-name')
        require(all(part and '..' not in part and not part.startswith('.') and
                    not part.endswith(('.', '.lock')) for part in h.split('/')), 'head-component')
        if not historical:
            require(b == 'main' and h not in ('ci-lite', 'field-lite'), 'topic-branches')
        elif number == 1:
            require((h, b) == ('ci-lite', 'main'), 'bootstrap-branches')
        elif number == 2:
            require(h == 'field-lite' and b in ('ci-lite', 'main'), 'app-branches')
        else:
            require(b == 'main' and h not in ('ci-lite', 'field-lite'), 'topic-branches')
        return number, b, h, oid(base['sha']), oid(head['sha']), sha
    require(kind == 'push' and ref == event['ref'] == 'refs/heads/main', 'push-target')
    require(not env.get('GITHUB_BASE_REF') and not env.get('GITHUB_HEAD_REF'), 'push-branches')
    require(all(event[p] is False for p in ('created', 'deleted', 'forced')), 'push-flags')
    require(event['after'] == event['head_commit']['id'] == sha, 'push-head')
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


def topic_manifests(parents, before, tip, new):
    chain = []
    while tip != before:
        require(len(parents[tip]) == 1, 'topic-lineage')
        chain.append(tip)
        tip = parents[tip][0]
    require(chain, 'topic-empty')
    return [manifest(commit) for commit in reversed(chain[1:])] + [new]


DISCLOSURE = re.compile(
    rb'-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|'
    rb'\bgh[pousr]_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{45,}\b|'
    rb'\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b|'
    rb'(?:[A-Za-z]:[/\\]Users[/\\]|/home/|/Users/)[A-Za-z0-9._-]+[/\\]',
)


def history_content(path, value, read=read_blob):
    data = read(value)
    require(blob(data) == value, 'history-blob')
    if path.startswith('tests/sample/input/'):
        require(B1_TOOL_PINS.get(path) == value, 'fixture-pin')
        return
    require(len(data) <= 8_000_000 and b'\0' not in data and not DISCLOSURE.search(data), 'disclosure')
    if path in DOCUMENTS:
        require(data.strip() and not data.decode('utf-8-sig').lstrip().startswith('#!'), 'document-format')


def review_b1(ci, old, new, stages, diff, read=read_blob):
    additional_checks(new)
    require(B1_REQUIRED <= new.keys(), 'b1-required')
    require(all(new.get(path) == value for path, value in B1_TOOL_PINS.items()), 'b1-toolchain')
    require(all(new.get(path) == value for path, value in EXTRA_PINS.items()), 'extra-pin')
    first = not old.keys() & B1_PRODUCT
    tests = B1_TESTS | {B1_FEATURE}
    if not first and diff & B1_PRODUCT:
        require(B1_FEATURE in diff, 'b1-feature-test')
    allowed = B1_REQUIRED | DOCUMENTS | tests | ci.keys()
    previous = old
    for files in stages:
        delta = changed(previous, files)
        require(delta and previous.keys() <= files.keys() and files.keys() <= allowed, 'b1-intermediate-paths')
        require(delta <= diff, 'b1-intermediate-paths')
        for path in sorted(delta):
            require(files[path] == new[path] or path in B1_PRODUCT | tests, 'b1-intermediate-bytes')
            history_content(path, files[path], read)
        previous = files


def control_policy(data):
    pin = digest(data[SELF]).encode()
    return (data[SELF], data[WF].replace(pin, b'VERIFIER'), *(data[path] for path in ORDER[2:]))


def review_controls(old, new, stages, diff):
    managed = set(ORDER)
    require(diff <= managed, 'mixed-ci')
    installed = old.keys() & managed
    require(installed in (LEGACY_CONTROLS, managed), 'control-base-set')
    migrating = installed == LEGACY_CONTROLS
    previous = old
    baseline = None if migrating else control_policy(control_bytes(old))
    for files in stages:
        delta = changed(previous, files)
        require(delta and delta <= diff and previous.keys() <= files.keys(), 'intermediate-ci')
        require(managed <= files.keys(), 'control-set')
        for path in sorted(delta):
            history_content(path, files[path])
        contents = control_bytes(files)
        controls(contents)
        if migrating and files != new:
            require(digest(contents[SELF]) == MIGRATION_INTERMEDIATE, 'migration-intermediate')
        elif baseline is not None:
            preserve(baseline, control_policy(contents))
        if not migrating:
            baseline = control_policy(contents)
        previous = files


def active_scope(ci, number, branch, before, head, sha, snapshot):
    parents, trees, _, old, new, diff = snapshot
    require(branch == 'main', 'active-base')
    if number:
        tip = head
    else:
        # For a merged PR verify its topic trees again. A regular single-parent
        # main event still has to cover its entire actual first-parent range.
        tip = parents[sha][1] if len(parents[sha]) == 2 else sha
    require(trees[tip] == trees[sha], 'topic-tree')
    stages = topic_manifests(parents, before, tip, new)
    if diff.intersection(ORDER):
        review_controls(old, new, stages, diff)
        require(all(new.get(path) == value for path, value in ci.items()), 'control-version')
        return 'controls'
    require(all(old.get(path) == value == new.get(path) for path, value in ci.items()), 'control-version')
    if diff <= DOCUMENTS:
        previous = old
        for files in stages:
            delta = changed(previous, files)
            require(delta and delta <= diff and all(path in files and files[path] == new.get(path) for path in delta),
                    'intermediate-docs')
            for path in sorted(delta):
                history_content(path, files[path])
            previous = files
        return 'docs'
    review_b1(ci, old, new, stages, diff)
    return 'b1'


def classify(ci, event, env, snapshot, read, historical=False, *, target=None):
    # Historical admission is exercised by built-in fixtures only.
    number, b, h, before, head, sha = target or parse(event, env, historical=historical)
    parents, trees, refs, old, new, diff = snapshot
    require(refs['HEAD'] == sha, 'checkout-target')
    require(refs[h] == head, 'head-ref')
    if historical:
        require(not parents[ROOT] and parents[REVIEWED] == [ROOT] and
                parents[PUBLISHED] == [REVIEWED] and parents[CHECKPOINT] == [PUBLISHED] and
                parents[PREVIOUS] == [CHECKPOINT] and parents[TIP] == [PREVIOUS], 'bootstrap-parents')
        require(all(trees[k] == v for k, v in ANCHORS.items()), 'bootstrap-trees')
    require(sha != before and head != before and before in history(parents, head), 'stale-base')
    require(oid(trees[sha]) == trees[head] and trees[before] != trees[sha], 'merge-tree')
    require(diff and diff == changed(old, new), 'path-delta')
    if number:
        require(refs[b] == before, 'base-ref')
        require(parents[sha] == [before, head], 'merge-order')
        hint = event['pull_request']['merge_commit_sha']
        require(hint in (None, sha) or hint not in parents, 'merge-in-history')
        if 'before' in event:
            previous = oid(event['before'])
            require(previous != head and previous in history(parents, head), 'sync-history')
    else:
        commits = [oid(c['id']) for c in event['commits']]
        require(len(commits) == len(set(commits)) and set(commits) ==
                history(parents, sha) - history(parents, before), 'push-range')
        require(event['head_commit']['tree_id'] == trees[sha], 'push-tree')
        require(all(c['tree_id'] == trees[c['id']] for c in event['commits']), 'push-trees')
        require(before in first_parents(parents, sha), 'push-lineage')
        if len(parents[sha]) > 1:
            require(len(parents[sha]) == 2 and trees[sha] == trees[parents[sha][1]], 'push-merge')

    if not historical:
        return active_scope(ci, number, b, before, head, sha, snapshot)

    def primer(commit):
        if commit == TIP:
            return False
        while parents[commit] != [TIP]:
            require(len(parents[commit]) == 1, 'bootstrap-lineage')
            previous = parents[commit][0]
            require(TIP in history(parents, previous), 'bootstrap-origin')
            check_increment(manifest(previous), manifest(commit))
            commit = previous
        return True

    def first_main(commit):
        pair = parents[commit]
        return len(pair) == 2 and pair[0] == ROOT and primer(pair[1]) and trees[pair[1]] == trees[commit]

    initial = {**README, **ci}
    if before == ROOT:
        require(old == README and new == initial and ci[RELAY] == BRIDGE, 'bootstrap-files')
        require((number == 1 and primer(head)) or (not number and first_main(sha)), 'bootstrap-history')
        return 'initial'

    require(number != 1 and parents[sha][0] == before and len(parents[sha]) == 2, 'application-merge')
    tip = parents[sha][1]
    if old == initial:
        require(number in (0, 2) and (primer(before) if b == 'ci-lite' else first_main(before)), 'introduction-base')
        require(REVIEWED in history(parents, FIELD), 'field-history')
        # Merge the current base into the exact field tip. Retargeting to
        # main may follow the ci-lite refresh or go straight to main.
        allowed = [[FIELD, before]]
        if b == 'main':
            refreshed = parents[tip][0]
            if parents[refreshed] == [FIELD, parents[before][1]] and trees[refreshed] == trees[tip]:
                allowed.append([refreshed, before])
        require(parents[tip] in allowed, 'field-refresh')
    else:
        require(number != 2 and b == 'main' and set(APP) <= old.keys(), 'product-base')
        require(any(first_main(commit) for commit in first_parents(parents, before)), 'main-history')
        if diff.intersection(ORDER):
            require(diff <= set(ORDER) and parents[tip] == [before], 'mixed-ci')
            review_controls(old, new, [new], diff)
        elif parents[tip] != [before]:
            # Check every intermediate tree, including changes subsequently
            # reverted. Only a linear series in one category may use this path.
            require(not diff & SUITES.keys() & old.keys(), 'multi-suite')
            chain = []
            while tip != before:
                require(len(parents[tip]) == 1, 'topic-lineage')
                chain.append(tip)
                tip = parents[tip][0]
            previous = old
            for commit in reversed(chain):
                files = manifest(commit)
                delta = changed(previous, files)
                require(delta and not delta.intersection(ORDER), 'intermediate-ci')
                # Ordinary app sources may be revised repeatedly. Each
                # step still has to pass the complete application contract.
                require(all(files.get(p) == new.get(p) or
                            (p in diff and p.startswith('app/')) for p in delta), 'intermediate-content')
                require(not delta & SUITES.keys() & previous.keys(), 'intermediate-suite')
                require(bool(delta & DOCUMENTS) == bool(diff & DOCUMENTS), 'mixed-history')
                application(ci, previous, files, lambda p: read_blob(files[p]))
                previous = files
            require(previous == new, 'topic-end')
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
        require(mode == '100644' and kind == 'blob' and path not in files, 'entry-mode')
        files[path] = oid(value)
    return files


def inspect(target):
    number, b, h, before, head, sha = target
    require(git('rev-parse', '--is-shallow-repository').strip() == 'false', 'shallow-checkout')
    refs = {'HEAD': git('rev-parse', 'HEAD').strip()}
    for branch in (b, h):
        refs[branch] = git('rev-parse', '--verify', 'refs/remotes/origin/' + branch).strip()
    if number:
        require(git('rev-parse', '--verify', f'refs/remotes/pull/{number}/merge').strip() == sha, 'merge-ref')
    parents, trees = {}, {}
    for line in git('log', '--format=%H %T %P', sha).splitlines():
        commit, tree, *links = line.split()
        parents[commit], trees[commit] = links, tree
    # Re-read both ends of each historical transition. The pinned tree IDs
    # also bind the modes and exact contents, including the original README.
    old, new = manifest(before), manifest(sha)
    diff = set(git('diff', '--name-only', '--no-renames', '-z', before, sha, '--').split('\0')[:-1])
    require(not git('status', '--porcelain', '--untracked-files=all', '--ignored'), 'workspace-status')
    require(all(not Path(p).is_symlink() and not Path(p).stat().st_mode & 0o111 and
                blob(Path(p).read_bytes()) == v for p, v in new.items()), 'workspace-bytes')
    return parents, trees, refs, old, new, diff


def receipt(job, scope, event, env, tree):
    run, attempt = env['GITHUB_RUN_ID'], env['GITHUB_RUN_ATTEMPT']
    require(all(re.fullmatch('[1-9][0-9]*', n) for n in (run, attempt)), 'run-attempt')
    return digest(json.dumps([job, scope, RID, PROVIDER_APP, run, attempt, env['GITHUB_EVENT_NAME'],
                              env['GITHUB_REF'], env['GITHUB_SHA'], tree, event],
                             sort_keys=True, separators=(',', ':')).encode())


def gate(scope, review, full, env):
    require(env['SCOPE'] == scope, 'gate-scope')
    require(env['REVIEW_RESULT'] == 'success' and env['REVIEW'] == review, 'gate-integrity')
    if scope in ('app', *ACTIVE_SCOPES):
        require(env['FULL_RESULT'] == 'success' and env['FULL'] == full, 'gate-full')
    else:
        require(scope == 'initial' and env['FULL_RESULT'] == 'skipped' and env['FULL'] == '', 'gate-initial')


def public_commit(value):
    # A superseded test merge need not be in the current checkout. Read the
    # public Git object without credentials or changes to local refs.
    value = oid(value)
    local = subprocess.run(['git', '--no-replace-objects', 'log', '-1', '--format=%H %T %P', value],
                           capture_output=True, text=True)
    if local.returncode == 0:
        commit, tree, *parents = local.stdout.split()
        require(commit == value, 'merge-hint-object')
        return [oid(parent) for parent in parents], oid(tree)
    url = 'https://api.github.com/repos/' + REPO + '/git/commits/' + value
    try:
        with urlopen(url, timeout=15) as response:
            require(response.geturl() == url, 'merge-hint-source')
            data = json.load(response)
    except (OSError, ValueError):
        raise Rejected('merge-hint-unavailable') from None
    require(data['sha'] == value, 'merge-hint-object')
    return [oid(parent['sha']) for parent in data['parents']], oid(data['tree']['sha'])


def revision_contains(older, newer):
    result = subprocess.run(['git', '--no-replace-objects', 'merge-base', '--is-ancestor', older, newer],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    require(result.returncode in (0, 1), 'merge-hint-history')
    return result.returncode == 0


def verify_merge_hint(hint, target, remote, read=public_commit, contains=revision_contains):
    number, _, _, before, head, sha = target
    if hint in (None, sha):
        return
    require(hint not in remote.values(), 'other-merge')
    links, tree = read(hint)
    require(len(links) == 2, 'merge-hint-parents')
    older_base, older_head = links
    require(older_base != older_head and contains(older_base, before) and contains(older_head, head)
            and contains(older_base, older_head) and not contains(older_head, before),
            'merge-hint-lineage')
    require(not any(name.startswith('refs/pull/') and name.endswith('/head')
                    and name != f'refs/pull/{number}/head' and value in (older_head, head)
                    for name, value in remote.items()), 'merge-hint-other-pr')
    require(git('rev-parse', older_head + '^{tree}').strip() == tree, 'merge-hint-tree')


def live_target(event, target):
    # Re-read public refs without checkout credentials. Never fetch or switch
    # revisions here. A moving target must get a new run.
    number, b, h, before, head, sha = target
    expected = {'refs/heads/' + h: head}
    patterns = []
    if number:
        expected['refs/heads/' + b] = before
        expected[f'refs/pull/{number}/head'] = head
        expected[f'refs/pull/{number}/merge'] = sha
        if event['pull_request']['merge_commit_sha'] not in (None, sha):
            patterns.extend(('refs/pull/*/head', 'refs/pull/*/merge'))
    rows = subprocess.check_output(
        ['git', '-c', 'credential.helper=', '-c', 'http.extraHeader=', 'ls-remote', '--refs',
         'https://github.com/' + REPO + '.git', *expected, *patterns],
        timeout=30, stderr=subprocess.DEVNULL, text=True)
    remote = {}
    for row in rows.splitlines():
        value, name = row.split('\t')
        require(name not in remote, 'duplicate-ref')
        remote[name] = oid(value)
    require(all(remote.get(k) == v for k, v in expected.items()), 'live-target')
    require(git('rev-parse', 'HEAD').strip() == sha, 'final-head')
    if number:
        hint = event['pull_request']['merge_commit_sha']
        verify_merge_hint(hint, target, remote)
        kind = 'pending' if hint is None else 'matching' if hint == sha else 'corroborated stale'
        print(f'Verified live target: {kind} merge notification')


def hosted(job, ci):
    env = os.environ
    require(env.get('GITHUB_ACTIONS') == 'true' and env['RUNNER_ENVIRONMENT'] == 'github-hosted' and
            env['RUNNER_OS'] == 'Linux' and env['GITHUB_JOB'] == ('integrity' if job == '--prior' else job), 'runner')
    event = json.loads(Path(env['GITHUB_EVENT_PATH']).read_text())
    require(env['GITHUB_SERVER_URL'] == 'https://github.com' and env['GITHUB_WORKFLOW'] == 'Lite', 'provider')
    owner = event['repository']['owner']
    require(owner['id'] == 326108615 and owner['login'] == env['GITHUB_REPOSITORY_OWNER'] ==
            REPO.split('/')[0], 'owner')
    target = parse(event, env)
    if job == '--prior':
        require(target[3] == env['BASE'], 'prior-base')
        prior(event, env, target)
        return live_target(event, target)
    snapshot = inspect(target)
    scope = classify(ci, event, env, snapshot, lambda p: Path(p).read_bytes(), target=target)
    tree = snapshot[1][target[-1]]
    review = receipt('integrity', scope, event, env, tree)
    full = receipt('full', scope, event, env, tree)
    if scope == 'initial':
        print('Initial README and CI-only history verified')
    if job == 'gate':
        gate(scope, review, full, env)
        live_target(event, target)
        print(f'Gate verified: {scope}')
        return
    if job == 'full':
        require(scope in ACTIVE_SCOPES and env['REVIEW'] == review, 'full-receipt')
        if scope == 'b1':
            subprocess.run(['bash', 'ci/full.sh', scope], check=True)
        elif scope == 'docs':
            print('Documentation full: commit range and disclosure checks passed')
        else:
            print('Control-only full: pinned files, transition and verifier fixtures checked')
    live_target(event, target)
    with open(env['GITHUB_OUTPUT'], 'a') as output:
        print('scope=' + scope, 'receipt=' + (full if job == 'full' else review), sep='\n', file=output)


def fixtures(data, ci):
    def legacy(*args):
        return classify(*args, historical=True)

    # Exercise the same decision functions with in-memory graphs, never hosted flags.
    # Verify diagnostic calls even in branches not entered by local fixtures.
    for call in ast.walk(ast.parse(data[SELF])):
        if isinstance(call, ast.Call) and isinstance(call.func, ast.Name) and call.func.id == 'require':
            require(len(call.args) == 2 and not call.keywords and isinstance(call.args[1], ast.Constant)
                    and isinstance(call.args[1].value, str), 'diagnostic-contract')
    rejected = 0

    def deny(fn, *args):
        nonlocal rejected
        try:
            fn(*args)
        except (Rejected, KeyError):
            rejected += 1
            return
        raise Rejected('fixture-negative')

    for name in data:
        deny(controls, {k: v for k, v in data.items() if k != name})
        deny(controls, {**data, name: data[name] + b'\n'})
    for path, token in [(WF, b'  full:'), (WF, b'  gate:'), (WF, b'  integrity:'),
                        (WF, b'needs: [integrity, full]'), (WF, b'persist-credentials: false'),
                        (WF, b'python3 -I - --prior'), (DRIVER, b'git archive HEAD -- app tests supabase'),
                        (WF, b'python3 -I ci/verify.py full'), (DRIVER, b'npm run check'),
                        (DRIVER, b'npm test'), (DRIVER, b'npm run build'),
                        (DRIVER, b'node tests/static.mjs'), (DRIVER, b'node tests/discard.mjs'), (DRIVER, b'for script in e2e integration'),
                        (DRIVER, b'/work:ro'), (DRIVER, b'# pass 3|# fail 0'),
                        (DRIVER, b'METRIC stage 4|METRIC page_errors 0'), (DRIVER, b'METRIC no_export_required 1'),
                        (DRIVER, b'METRIC stage 43'), (DRIVER, b'METRIC stage 89'), (DRIVER, b'complete "$end"'),
                        (DRIVER, b'--network=none'), (DRIVER, b'github-hosted')]:
        require(token in data[path], 'fixture-binding')
        deny(controls, {**data, path: data[path].replace(token, b'true')})

    c, m, f, q, r, s, a, h, z = [str(i) * 40 for i in range(1, 10)]
    f = FIELD
    parents = {ROOT: [], REVIEWED: [ROOT], PUBLISHED: [REVIEWED],
               CHECKPOINT: [PUBLISHED], PREVIOUS: [CHECKPOINT], TIP: [PREVIOUS],
               c: [TIP], m: [ROOT, c],
               f: [REVIEWED], q: [f, c], r: [c, q], s: [q, m], a: [m, s], h: [a], z: [a, h]}
    trees = {k: blob(k.encode()) for k in parents}
    trees.update(ANCHORS)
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
        require(legacy(ci, event, env, snapshot, None) == scope, 'fixture-scope')
        for field in ('GITHUB_EVENT_NAME', 'GITHUB_SHA', 'GITHUB_REPOSITORY_ID',
                      'GITHUB_WORKFLOW_REF', 'GITHUB_WORKFLOW_SHA', 'GITHUB_REF'):
            deny(legacy, ci, event, {**env, field: 'other'}, snapshot, None)
        deny(legacy, ci, {**event, 'repository': {**repo, 'id': 1}}, env, snapshot, None)
        if n:
            deny(legacy, ci, {**event, 'action': 'closed'}, env, snapshot, None)
            for side in ('head', 'base'):
                altered = deepcopy(event)
                altered['pull_request'][side]['repo'] = dict(id=2, full_name=REPO)
                deny(legacy, ci, altered, env, snapshot, None)
            altered = deepcopy(event)
            for action in PR_ACTIONS:
                altered['action'] = action
                for hint in (sha, None, 'a' * 40):
                    altered['pull_request']['merge_commit_sha'] = hint
                    require(legacy(ci, altered, env, snapshot, None) == scope, 'fixture-merge-notice')
            altered['action'] = 'synchronize'
            for hint in ('', '0' * 40, 'invalid', 42, head, before):
                altered['pull_request']['merge_commit_sha'] = hint
                deny(legacy, ci, altered, env, snapshot, None)
            altered['pull_request']['merge_commit_sha'] = sha
            deny(legacy, ci, {**altered, 'before': head}, env, snapshot, None)
            deny(legacy, ci, {**altered, 'after': before}, env, snapshot, None)
            del altered['pull_request']['merge_commit_sha']
            deny(legacy, ci, altered, env, snapshot, None)
            altered['pull_request']['merge_commit_sha'] = ROOT
            deny(legacy, ci, altered, env, snapshot, None)
        else:
            for patch in [dict(commits=[]), dict(forced=True), dict(before=h), dict(after=ROOT),
                          dict(ref='refs/tags/main'), dict(head_commit=dict(id=sha)), dict(head_commit=dict(id=sha, tree_id=ROOT))]:
                deny(legacy, ci, {**event, **patch}, env, snapshot, None)
        for key in refs:
            altered = deepcopy(snapshot)
            altered[2][key] = 'e' * 40
            deny(legacy, ci, event, env, altered, None)
        for i, k, value in [(0, sha, [head, before] if n else []),
                            (0, REVIEWED, []), (1, sha, 'b' * 40)]:
            altered = deepcopy(snapshot)
            altered[i][k] = value
            deny(legacy, ci, event, env, altered, None)
        deny(legacy, ci, event, env, (*snapshot[:-1], set()), None)
        for commit, links in [(PUBLISHED, [ROOT]), (CHECKPOINT, [REVIEWED]), (PREVIOUS, [PUBLISHED]),
                              (TIP, [CHECKPOINT]),
                              (c, [CHECKPOINT]), (c, [TIP, f])]:
            altered = deepcopy(snapshot)
            altered[0][commit] = links
            deny(legacy, ci, event, env, altered, None)
        for key in ANCHORS:
            altered = deepcopy(snapshot)
            altered[1][key] = h
            deny(legacy, ci, event, env, altered, None)
        if n == 3 or before == a:
            altered = deepcopy(snapshot)
            altered[0][h] = [a, f]
            deny(legacy, ci, event, env, altered, None)
        for files in [initial if scope == 'app' else app, {**new, '.npmrc': h},
                      {**new, SELF: h}, {**new, WF: h}, {**new, 'tests/unit.mjs': h}]:
            deny(legacy, ci, event, env, (*snapshot[:4], files, changed(old, files)), None)
        review = receipt('integrity', scope, event, env, trees[sha])
        full = receipt('full', scope, event, env, trees[sha])
        passed = dict(REVIEW_RESULT='success', REVIEW=review, SCOPE=scope,
                      FULL_RESULT='success' if scope == 'app' else 'skipped',
                      FULL=full if scope == 'app' else '')
        gate(scope, review, full, passed)
        for key in passed:
            deny(gate, scope, review, full, {k: v for k, v in passed.items() if k != key})
        states = ('success', 'failure', 'cancelled', 'skipped', 'neutral', 'unknown')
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

    direct = {**parents, s: [FIELD, m]}
    original = parents
    parents = direct
    sample(2, 'main', 'field-lite', m, s, a, initial, app, 'app')
    parents = original

    deny(device_contract, {**PACKAGE, 'private': 1}, CONFIG_PIN, STATIC_PIN)
    for invalid in (b'{"private":1}', b'{"private":false,"private":true}'):
        files = {**app, **dict.fromkeys(DEVICE, h), 'package.json': blob(invalid)}
        deny(application, ci, app, files, lambda p: invalid)
    docs = {p: blob(b'text') for p in DOCUMENTS}
    application(ci, app, {**app, **docs}, lambda p: b'text')
    deny(application, ci, app, {**update, **docs}, lambda p: b'text')
    deny(application, ci, app, {**app, 'LICENSE': blob(b'#!/bin/sh')}, lambda p: b'#!/bin/sh')
    deny(application, ci, app, {**app, 'licenses/script.py': h}, None)

    baseline = control_policy(data)
    preserve(baseline, (baseline[0] + b'\n# clarification\n', *baseline[1:]))
    deny(preserve, baseline, (b'pass', *baseline[1:]))
    deny(preserve, baseline, (baseline[0], b'true', *baseline[2:]))
    for name in SUITES:
        deny(keep_suite, name, b'')
        deny(keep_suite, name, b'process.exit(0)')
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
    print('Eight event paths, application contract and', rejected, 'rejection cases passed')


def active_fixtures(data, ci):
    def denied(code, fn, *args):
        try:
            fn(*args)
        except Rejected as failure:
            require(failure.args == (code,), 'active-fixture-reason')
        else:
            raise Rejected('active-fixture-accept')

    require(controls(data) == ci and {p for p in ORDER if p.startswith('ci/b1-')} == {
        'ci/b1-quality.mjs', 'ci/b1-regression/loopback.mjs', 'ci/b1-regression/tests/browser.mjs',
        'ci/b1-regression/tests/purge.mjs', 'ci/b1-regression/unit.mjs', 'ci/b1-regression/fixtures.mjs',
    }, 'active-runner-set')
    app, test = 'app/device.ts', B1_FEATURE
    original = {**ci, **B1_TOOL_PINS, **dict.fromkeys(B1_PRODUCT | B1_TESTS | {'README.md'}, blob(b'original'))}
    app_bytes, test_bytes = b'const visible = 2;\n', b'assert.equal(visible, 2);\n'
    proposed = {**original, app: blob(app_bytes), test: blob(test_bytes)}
    affected = {app, test}
    blobs = {blob(b): b for b in (app_bytes, test_bytes)}
    review_b1(ci, original, proposed, [{**original, app: blob(app_bytes)}, proposed], affected, blobs.__getitem__)
    denied('b1-feature-test', review_b1, ci, original, proposed, [proposed], {app}, blobs.__getitem__)
    missing = {p: value for p, value in proposed.items() if p != 'tests/browser.mjs'}
    denied('b1-required', review_b1, ci, original, missing, [missing], affected, blobs.__getitem__)
    changed_lock = {**proposed, 'package-lock.json': blob(app_bytes)}
    denied('b1-toolchain', review_b1, ci, original, changed_lock, [changed_lock], affected, blobs.__getitem__)
    hidden = {**proposed, 'hidden.env': blob(app_bytes)}
    denied('b1-intermediate-paths', review_b1, ci, original, proposed, [hidden, proposed], affected, blobs.__getitem__)
    text = b'workspace ' + b'/ho' + b'me/fixture/path/'
    denied('disclosure', history_content, app, blob(text), lambda _: text)
    for scope in ACTIVE_SCOPES:
        approved = dict(SCOPE=scope, REVIEW_RESULT='success', REVIEW='review', FULL_RESULT='success', FULL='full')
        gate(scope, 'review', 'full', approved)
        denied('gate-full', gate, scope, 'review', 'full', dict(approved, FULL_RESULT='skipped'))
        denied('gate-full', gate, scope, 'review', 'full', dict(approved, FULL=''))
        denied('gate-integrity', gate, scope, 'review', 'full', dict(approved, REVIEW_RESULT='failure'))
    print('Active verifier: mutable B1, protected tools, intermediate scope and required results verified')


def main():
    args = sys.argv[1:]
    if args == ['--prior']:
        return hosted('--prior', None)
    data = {p: Path(p).read_bytes() for p in files_under('ci', '.github')}
    ci = controls(data)
    fixtures(data, ci)
    active_fixtures(data, ci)
    if args == ['--files']:
        skip = {'.git', '.github', 'ci', 'node_modules', 'dist', '.compiled', '.synthetic'}
        root = [p for p in Path('.').iterdir() if p.name not in skip]
        require(not any(p.is_symlink() for p in root), 'root-link')
        paths = files_under(*(p for p in root if p.is_dir())) | {p.name for p in root if p.is_file()}
        if os.name == 'posix':
            require(all(not Path(p).stat().st_mode & 0o111 for p in paths | ci.keys()), 'executable-mode')
        files = {p: blob(Path(p).read_bytes()) for p in paths}
        if files == README:
            return print('Initial files accepted')
        application(ci, {}, {**ci, **files}, lambda p: Path(p).read_bytes())
        print('Application files accepted')
    elif args:
        require(len(args) == 1 and args[0] in ('integrity', 'full', 'gate'), 'job-name')
        hosted(args[0], ci)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        trace = error.__traceback__
        while trace.tb_next and trace.tb_next.tb_frame.f_code.co_name != 'require':
            trace = trace.tb_next
        stage = trace.tb_frame.f_code.co_name
        if stage not in globals():
            stage = 'validation'
        code = error.args[0] if isinstance(error, Rejected) and error.args else 'validation'
        sys.exit('Rejected: ' + code + ' ' + stage + ' L' + str(trace.tb_lineno))
