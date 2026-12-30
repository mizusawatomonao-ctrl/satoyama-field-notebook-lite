"""Run from the repository root. The optional --pr mode also checks the event and Git tree."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import textwrap

REPO = 'mizusawatomonao-ctrl/satoyama-field-notebook-lite'
CI, FIELD = ('ci-lite', 'main'), ('field-lite', 'ci-lite')
WORKFLOW, FULL, RELAY = '.github/workflows/lite.yml', 'ci/full.sh', 'ci/relay.mjs'

# Exact reviewed bytes after newline normalization. Review the entire file before updating.
PINS = {
    WORKFLOW: '991c2879e6ccf270efe1f9f37a88367e194ef7880e4afa057140743bdf94bc30',
    FULL: 'b50d34b34c8d977bcbf4d013ff8188f2beb80e8145a9e2778f3e83a0857767e6',
    RELAY: '0077702ecac57c668ecc153d12d5159910f035ad7a374ee30edd1e2ad87b000d',
}


def require(ok, reason):
    if not ok:
        raise SystemExit(reason)


def valid(files):
    return files.keys() == PINS.keys() and all(
        hashlib.sha256(files[name].encode()).hexdigest() == digest
        for name, digest in PINS.items()
    )


def verify(files):
    require(valid(files), 'CI files differ from reviewed checksums')
    for name in files:
        require(not valid({k: v for k, v in files.items() if k != name}), 'missing file accepted')
    missing_full = files[WORKFLOW].split('  full:\n')[0] + '  gate:\n' + files[WORKFLOW].split('  gate:\n')[1]
    require(not valid({**files, WORKFLOW: missing_full}), 'missing full job accepted')
    for name, old, new in [
        (WORKFLOW, '  full:', '  disabled:'),
        (WORKFLOW, 'bash ci/full.sh', 'true'),
        (WORKFLOW, 'field-lite/ci-lite/success', 'field-lite/ci-lite/skipped'),
        (FULL, 'build e2e integration', 'build e2e'),
        (FULL, 'build e2e integration', 'build integration'),
        (FULL, 'npm test', 'true'),
        (FULL, '--network=none', '--network=host'),
    ]:
        require(old in files[name], 'negative fixture is stale')
        require(not valid({**files, name: files[name].replace(old, new)}), 'broken CI accepted')
    print('Reviewed workflow, runner, relay and negative fixtures OK')


def git(*args):
    return subprocess.check_output(['git', *args], text=True).strip()


def verify_pr(workflow):
    event = json.loads(Path(os.environ['GITHUB_EVENT_PATH']).read_text())
    pr = event['pull_request']
    head, base = pr['head'], pr['base']
    pair = head['ref'], base['ref']
    require(os.environ['GITHUB_EVENT_NAME'] == 'pull_request' and
            event['action'] in ('opened', 'synchronize', 'reopened') and
            os.environ['GITHUB_REPOSITORY'] == head['repo']['full_name'] ==
            base['repo']['full_name'] == REPO and pair in (CI, FIELD), 'unexpected PR')
    require(git('rev-parse', 'HEAD') == os.environ['GITHUB_SHA'], 'unexpected checkout')
    require(git('show', '-s', '--format=%P', 'HEAD').split() == [base['sha'], head['sha']],
            'merge parents differ')
    require(git('rev-parse', 'HEAD^{tree}') == git('rev-parse', head['sha'] + '^{tree}'),
            'merge tree differs from reviewed head')
    tree = git('ls-tree', '-r', '-z', 'HEAD').rstrip('\0').split('\0')
    require(all(x.startswith('100644 ') or x.startswith('100755 ') for x in tree),
            'symlinks and submodules are not supported')
    paths = {x.split('\t', 1)[1] for x in tree}
    controlled = set(PINS) | {'ci/verify.py'}
    require({p for p in paths if p.startswith(('.github/', 'ci/'))} == controlled,
            'unexpected CI files')
    if pair == CI:
        require(paths == controlled | {'README.md'}, 'expected standalone CI tree')
    else:
        require(not git('diff', '--name-only', base['sha'], 'HEAD', '--', '.github', 'ci'),
                'implementation changed CI')
        require({'package.json', 'package-lock.json', 'supabase/config.toml'} <= paths and
                any(p.startswith('supabase/migrations/') and p.endswith('.sql') for p in paths),
                'implementation inputs missing')



def verify_gate(workflow):
    # Exercise the actual gate against every combination of job outcomes.
    gate = textwrap.dedent(workflow.rsplit('      run: |\n', 1)[1])
    states = ('success', 'failure', 'cancelled', 'skipped')
    for h, b in (CI, FIELD):
        for integrity in states:
            for full in states:
                expected = integrity == 'success' and full == ('skipped' if (h, b) == CI else 'success')
                result = subprocess.run(['bash', '-ec', gate], env={
                    'GITHUB_HEAD_REF': h, 'GITHUB_BASE_REF': b, 'INTEGRITY': integrity, 'FULL': full
                })
                require((result.returncode == 0) == expected, 'incorrect gate result')
    print('Gate matrix OK')


files = {name: Path(name).read_text(encoding='utf8') for name in PINS}
verify(files)
verify_gate(files[WORKFLOW])
if sys.argv[1:] == ['--pr']:
    verify_pr(files[WORKFLOW])
