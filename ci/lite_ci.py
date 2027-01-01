"""Lite CI target, history and job-result checks. Uses Git and the Python standard library."""
from dataclasses import dataclass
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import subprocess
import sys

REPO = 'mizusawatomonao-ctrl/satoyama-field-notebook-lite'
REPO_ID = 1517392101
WORKFLOW = '.github/workflows/lite.yml'
URL = f'https://github.com/{REPO}.git'
ACTIONS = {'opened', 'synchronize', 'reopened', 'edited', 'ready_for_review'}
DOCS = {'README.md', 'README.ja.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md',
        'CONTRIBUTING.md', 'SECURITY.md', 'CHANGELOG.md'}
CONTROLS = {WORKFLOW, 'ci/verify.py', 'ci/lite_ci.py', 'ci/test_lite_ci.py', 'ci/full.sh', 'ci/relay.mjs',
            'ci/b1-quality.mjs', 'ci/b1-regression/fixtures.mjs', 'ci/b1-regression/unit.mjs',
            'ci/b1-regression/loopback.mjs', 'ci/b1-regression/tests/browser.mjs',
            'ci/b1-regression/tests/purge.mjs'}
B1 = {'package.json', 'package-lock.json', 'tsconfig.json', 'build.mjs', 'loopback.mjs',
      'start.mjs', 'app/device.ts', 'app/device.html', 'app/device-sw.js', 'app/vault.ts',
      'tests/browser.mjs', 'tests/purge.mjs', 'tests/all.mjs'}
PRIVATE_PATH = re.compile(
    r'(?:^|/)(?:\.env(?:\.|$)|\.npmrc$|\.netrc$|\.(?:git|aws|ssh|codex(?:-attachments)?)(?:/|$)|'
    r'(?:logs|private|profiles?|node_modules|dist-basic)(?:/|$)|[^/]+\.(?:log|sqlite3?|pem|pfx|p12|key|zip|tar|gz)$)',
    re.I
)
SAMPLE_MEDIA = {'tests/sample/input/a.png','tests/sample/input/b.png','tests/sample/input/c.webm'}
DISCLOSURE = re.compile(
    rb'-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|'
    rb'\bgh[pousr]_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{45,}\b|'
    rb'\b(?:xox[baprs]-[\w-]{16,}|AIza[\w-]{35}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,})\b|'
    rb'(?i:\b(?:password|passwd|client[_-]?secret|api[_-]?key|service[_-]?role[_-]?key|'
    rb'access[_-]?token|refresh[_-]?token)["\x27]?\s*[:=]\s*["\x27]?[A-Za-z0-9+/=_-]{12,})|'
    rb'(?i:\b(?:https?|postgres(?:ql)?|mongodb(?:\+srv)?):\/\/[^\s/@\x27":]+:[^\s/@\x27"]+@)|'
    rb'\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b|'
    rb'(?i:(?:[A-Z]:[/\\]Users[/\\]|/home/|/Users/)[A-Za-z0-9._-]+[/\\])'
)


class Reject(Exception):
    """A specific review condition was not met."""


def require(condition, reason):
    if not condition:
        raise Reject(reason)


def git(*args, binary=False):
    completed = subprocess.run(['git', '--no-replace-objects', *args], capture_output=True,
                               timeout=45)
    require(completed.returncode == 0, 'git-object-or-ref-unavailable')
    return completed.stdout if binary else completed.stdout.decode('utf-8').strip()


def oid(value):
    require(isinstance(value, str) and re.fullmatch('[0-9a-f]{40}', value)
            and value != '0' * 40, 'object-id')
    return value


def number(value):
    require(isinstance(value, str) and re.fullmatch('[1-9][0-9]*', value), 'run-identity')
    return value


def repo(value):
    require(value['id'] == REPO_ID and value['full_name'] == REPO, 'repository')


@dataclass(frozen=True)
class Target:
    kind: str
    base: str
    head: str
    sha: str
    ref: str
    head_ref: str = 'refs/heads/main'
    pr: int = 0
    notice: str | None = None

    def refs(self):
        if self.kind == 'push':
            return {self.ref: self.sha}
        return {'refs/heads/main': self.base, self.head_ref: self.head,
                f'refs/pull/{self.pr}/head': self.head, self.ref: self.sha}


def parse(event, env):
    repo(event['repository'])
    require(env['GITHUB_REPOSITORY'] == REPO and env['GITHUB_REPOSITORY_ID'] == str(REPO_ID),
            'runner-repository')
    kind, ref, sha = env['GITHUB_EVENT_NAME'], env['GITHUB_REF'], oid(env['GITHUB_SHA'])
    require(env['GITHUB_WORKFLOW_REF'] == f'{REPO}/{WORKFLOW}@{ref}'
            and env['GITHUB_WORKFLOW_SHA'] == sha, 'workflow-revision')
    if kind == 'push':
        require(ref == event['ref'] == 'refs/heads/main'
                and all(event[flag] is False for flag in ('created', 'deleted', 'forced'))
                and event['after'] == event['head_commit']['id'] == sha, 'main-push')
        return Target(kind, oid(event['before']), sha, sha, ref)
    require(kind == 'pull_request' and event['action'] in ACTIONS, 'event')
    pr, n = event['pull_request'], event['number']
    require(type(n) is int and n > 0 and pr['number'] == n and pr['state'] == 'open'
            and ref == f'refs/pull/{n}/merge', 'pr-identity')
    left, right = pr['base'], pr['head']
    repo(left['repo'])
    repo(right['repo'])
    branch = right['ref']
    head_ref = f'refs/heads/{branch}'
    require(left['ref'] == env['GITHUB_BASE_REF'] == 'main'
            and branch == env['GITHUB_HEAD_REF'] and branch != 'main'
            and git('check-ref-format', '--normalize', head_ref) == head_ref, 'pr-branches')
    require('merge_commit_sha' in pr, 'merge-notice-missing')
    notice = pr['merge_commit_sha']
    if notice is not None:
        notice = oid(notice)
    head = oid(right['sha'])
    require(event.get('after', head) == head, 'notification-head')
    return Target(kind, oid(left['sha']), head, sha, ref, head_ref, n, notice)


def ancestors(sha):
    return set(git('rev-list', sha).splitlines())


def identity(sha):
    tree, *parents = git('show', '-s', '--format=%T %P', sha).split()
    return tree, parents


def merge_tree(base, head):
    return oid(git('merge-tree', '--write-tree', base, head))


def checkout(target):
    require(git('rev-parse', '--is-shallow-repository') == 'false', 'shallow-checkout')
    require(git('rev-parse', 'HEAD') == target.sha and
            not git('status', '--porcelain', '--untracked-files=all', '--ignored'), 'checkout')
    tree, parents = identity(target.sha)
    if target.kind == 'pull_request':
        require(parents == [target.base, target.head], 'merge-order')
        require(tree == merge_tree(target.base, target.head), 'merge-tree')
    else:
        first = git('rev-list', '--first-parent', target.sha).splitlines()[1:]
        require(target.base in first, 'main-range')
        for change in first[:first.index(target.base)] + [target.sha]:
            content, links = identity(change)
            require(len(links) <= 2, 'main-merge-parents')
            if len(links) == 2:
                require(content == merge_tree(*links), 'main-merge-tree')
    return tree


def lookup_notice(value):
    # A previous synthetic merge may no longer be advertised under a ref.
    import urllib.request

    local = subprocess.run(['git', '--no-replace-objects', 'cat-file', '-t', value],
                           capture_output=True, timeout=10)
    if local.returncode == 0:
        require(local.stdout.strip() == b'commit', 'merge-notice-object')
        return identity(value)
    uri = f'https://api.github.com/repos/{REPO}/git/commits/{value}'
    try:
        with urllib.request.urlopen(uri, timeout=12) as response:
            require(response.geturl() == uri, 'merge-notice-source')
            data = json.load(response)
    except (OSError, ValueError):
        raise Reject('merge-notice-unavailable') from None
    require(data['sha'] == value, 'merge-notice-object')
    return oid(data['tree']['sha']), [oid(parent['sha']) for parent in data['parents']]


def live(target, *, verify_notice, read=lookup_notice):
    expected = target.refs()
    stale = target.notice not in (None, target.sha)
    candidate_heads = {target.head}
    # The integrity job establishes any historical notice. Later jobs bind to
    # its successful check for exactly the same job payload and runner attempt.
    if stale and verify_notice:
        tree, links = read(target.notice)
        require(len(links) == 2, 'merge-notice-parents')
        old_base, old_head = links
        require(old_base in ancestors(target.base) and old_head in ancestors(target.head)
                and old_head not in ancestors(target.base), 'merge-notice-lineage')
        require(tree == merge_tree(old_base, old_head), 'merge-notice-tree')
        candidate_heads.add(old_head)
    patterns = ('refs/pull/*/head', 'refs/pull/*/merge') if stale else ()
    remote = {}
    for row in git('-c', 'credential.helper=', '-c', 'http.extraHeader=', 'ls-remote',
                   '--refs', URL, *expected, *patterns).splitlines():
        value, ref = row.split('\t')
        require(ref not in remote, 'duplicate-ref')
        remote[ref] = oid(value)
    require(all(remote.get(ref) == value for ref, value in expected.items()), 'live-ref-moved')
    if stale:
        require(target.notice not in remote.values() and
                not any(key.startswith('refs/pull/') and key.endswith('/head')
                        and key != f'refs/pull/{target.pr}/head' and value in candidate_heads
                        for key, value in remote.items()), 'merge-notice-other-pr')
    require(git('rev-parse', 'HEAD') == target.sha, 'checkout-moved')


def category(path):
    if path in DOCS or re.fullmatch(r'docs/(?:[a-z0-9-]+/)*[a-z0-9.-]+\.md', path):
        return 'docs'
    if path in CONTROLS:
        return 'ci'
    return 'product'


def names(base, tip):
    return set(git('diff', '--no-renames', '--name-only', '-z', base, tip, binary=True).decode().split('\0')) - {''}


def files(commit):
    entries = {}
    for entry in git('ls-tree', '-rz', commit).split('\0'):
        if entry:
            metadata, path = entry.split('\t', 1)
            mode, kind, blob = metadata.split()
            require(mode == '100644' and kind == 'blob' and path not in entries, 'file-mode')
            entries[path] = blob
    return entries


def review(target, final):
    require(final, 'empty-change')
    seen = set()
    for commit in git('rev-list', '--reverse', '--topo-order', target.sha, '--not', target.base).splitlines():
        entries = files(commit)
        parents = identity(commit)[1]
        require(parents, 'root-in-range')
        changed = names(parents[0], commit)
        require(not any(PRIVATE_PATH.search(p) for p in changed & entries.keys()), 'private-path')
        require(all(p in final or category(p) != 'product' for p in changed), 'intermediate-product')
        for path in changed & entries.keys():
            blob = entries[path]
            if (path, blob) in seen:
                continue
            seen.add((path, blob))
            require(int(git('cat-file', '-s', blob)) <= 8_000_000, 'oversized-change')
            data = git('cat-file', 'blob', oid(blob), binary=True)
            if path not in SAMPLE_MEDIA:
                require(b'\0' not in data, 'unexpected-binary')
                require(not DISCLOSURE.search(data), 'disclosure')
                data.decode('utf-8-sig')
            if category(path) == 'docs':
                require(data.strip() and b'\0' not in data
                        and not data.lstrip().startswith(b'#!'), 'document-content')
                data.decode('utf-8-sig')


def scope_for(target, final):
    scopes = {category(path) for path in final}
    # Changes to the CI itself also exercise the installed product checks.
    if 'ci' in scopes and 'app/device.ts' in files(target.sha):
        scopes.add('product')
    return ','.join(sorted(scopes))


def event_identity(event):
    payload = json.dumps(event, sort_keys=True, separators=(',', ':')).encode()
    return sha256(payload).hexdigest()


def stamp(env, target, tree, scope, job, event_id):
    return '/'.join((job, number(env['GITHUB_RUN_ID']), number(env['GITHUB_RUN_ATTEMPT']),
                     env['GITHUB_WORKFLOW_SHA'], target.sha, tree, scope, event_id))


def tests(active):
    subprocess.run([sys.executable, '-I', '-B', 'ci/test_lite_ci.py'], check=True)
    subprocess.run(['bash', '-n', 'ci/full.sh'], check=True)
    for path in sorted(p for p in CONTROLS if p.endswith('.mjs')):
        subprocess.run(['node', '--check', path], check=True)
    if 'docs' in active.split(','):
        print('Documentation content and history validated by integrity')
    if 'product' in active.split(','):
        require(B1 <= files('HEAD').keys(), 'b1-inputs-missing')
        subprocess.run(['bash', 'ci/full.sh', 'b1'], check=True)
    else:
        print('Product checks not applicable: documentation or CI changes before B1 installation')


def completed(env, job, expected):
    require(env.get(job+'_RESULT') == 'success', 'required-'+job.lower())
    require(env.get(job+'_STAMP') == expected, 'result-version-'+job.lower())


def main(job, env):
    require(job in ('integrity', 'full', 'gate') and job == env.get('GITHUB_JOB')
            and env.get('GITHUB_ACTIONS') == 'true'
            and env.get('GITHUB_SERVER_URL') == 'https://github.com'
            and env.get('RUNNER_ENVIRONMENT') == 'github-hosted'
            and env.get('RUNNER_OS') == 'Linux', 'runner')
    event = json.loads(Path(env['GITHUB_EVENT_PATH']).read_text())
    target = parse(event, env)
    event_id = event_identity(event)
    tree = checkout(target)
    final = names(target.base, target.sha)
    scope = scope_for(target, final)
    if target.kind == 'push':
        advertised = event['head_commit'].get('tree_id', tree)
        require(advertised == tree, 'main-tree-notification')
    if job == 'integrity':
        review(target, final)
    else:
        require(scope and env.get('SCOPE') == scope, 'scope-mismatch')
    if job != 'integrity':
        completed(env, 'INTEGRITY', stamp(env, target, tree, scope, 'integrity', event_id))
    if job == 'full':
        tests(scope)
    if job == 'gate':
        completed(env, 'FULL', stamp(env, target, tree, scope, 'full', event_id))
    live(target, verify_notice=job == 'integrity')
    print(f'{job}: checkout {target.sha} tree {tree}; scope {scope}')
    if job != 'gate':
        expected = stamp(env, target, tree, scope, job, event_id)
        with Path(env['GITHUB_OUTPUT']).open('a', encoding='utf-8') as output:
            print(f'scope={scope}\nstamp={expected}', file=output)


if __name__ == '__main__':
    try:
        main(sys.argv[1], os.environ)
    except Reject as error:
        sys.exit(f'Rejected: {error}')
    except (IndexError, KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError):
        sys.exit('Rejected: malformed-input-or-check-failed')