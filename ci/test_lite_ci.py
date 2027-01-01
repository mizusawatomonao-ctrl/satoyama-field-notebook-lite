"""Fast checks for Lite target selection and per-attempt gate outputs."""
import copy
from pathlib import Path
import runpy
import unittest
from unittest.mock import patch

ci = runpy.run_path(str(Path(__file__).with_name('lite_ci.py')))
G = ci['parse'].__globals__
X, Y, Z = '1'*40, '2'*40, '3'*40


class ReviewTests(unittest.TestCase):
    def setUp(self):
        repo = {'id':ci['REPO_ID'], 'full_name':ci['REPO']}
        ref = 'refs/pull/23/merge'
        self.event = {'repository':repo, 'number':23, 'action':'opened', 'pull_request':{
            'number':23, 'state':'open', 'merge_commit_sha':None,
            'base':{'repo':repo,'ref':'main','sha':X},
            'head':{'repo':repo,'ref':'ci/new','sha':Y}}}
        self.env = {'GITHUB_EVENT_NAME':'pull_request', 'GITHUB_REF':ref, 'GITHUB_SHA':Z,
                    'GITHUB_REPOSITORY':ci['REPO'], 'GITHUB_REPOSITORY_ID':str(ci['REPO_ID']),
                    'GITHUB_WORKFLOW_REF':f"{ci['REPO']}/{ci['WORKFLOW']}@{ref}",
                    'GITHUB_WORKFLOW_SHA':Z, 'GITHUB_BASE_REF':'main',
                    'GITHUB_HEAD_REF':'ci/new', 'GITHUB_RUN_ID':'50', 'GITHUB_RUN_ATTEMPT':'1'}

    def parse(self):
        with patch.dict(G, git=lambda *args:args[-1]):
            return ci['parse'](self.event,self.env)

    def test_supported_pr_events_bind_checkout(self):
        for action in sorted(ci['ACTIONS']):
            self.event['action']=action
            for notice in (Z, None, '4'*40):
                with self.subTest(action=action,notice=notice):
                    self.event['pull_request']['merge_commit_sha']=notice
                    target=self.parse()
                    self.assertEqual((target.sha,target.base,target.head),(Z,X,Y))

    def test_notification_absent_or_invalid(self):
        del self.event['pull_request']['merge_commit_sha']
        with self.assertRaisesRegex(ci['Reject'],'^merge-notice-missing$'):
            self.parse()
        for notice in ('', 7, '0'*40):
            with self.subTest(notice=notice):
                self.event['pull_request']['merge_commit_sha']=notice
                with self.assertRaisesRegex(ci['Reject'],'^object-id$'):
                    self.parse()

    def test_wrong_repo_or_wrong_pr(self):
        original=copy.deepcopy(self.event)
        self.event['pull_request']['head']['repo']={'id':1,'full_name':ci['REPO']}
        with self.assertRaisesRegex(ci['Reject'],'^repository$'):
            self.parse()
        self.event=original
        self.event['number']=24
        with self.assertRaisesRegex(ci['Reject'],'^pr-identity$'):
            self.parse()

    def test_docs_allowlist_keeps_machine_inputs_in_product(self):
        for path, expected in (('README.md','docs'),('docs/setup-guide.md','docs'),
                               ('docs/runtime.json','product'),('docs/setup.sh','product'),
                               ('app/instructions.md','product'),('.github/workflows/lite.yml','ci')):
            self.assertEqual(ci['category'](path),expected)

    def test_failed_missing_or_replayed_job_result(self):
        target=self.parse()
        event_id = ci['event_identity'](self.event)
        for job in ('INTEGRITY','FULL'):
            expected=ci['stamp'](self.env,target,X,'ci',job.lower(),event_id)
            passed={job+'_RESULT':'success',job+'_STAMP':expected}
            ci['completed'](passed,job,expected)
            for result in ('failure','skipped','neutral','cancelled','unknown',None):
                with self.subTest(job=job,result=result):
                    with self.assertRaisesRegex(ci['Reject'],f'^required-{job.lower()}$'):
                        ci['completed']({**passed,job+'_RESULT':result},job,expected)
            altered=copy.deepcopy(self.event)
            altered['pull_request']['merge_commit_sha']='4'*40
            wrong=ci['stamp'](self.env,target,X,'ci',job.lower(),ci['event_identity'](altered))
            with self.assertRaisesRegex(ci['Reject'],f'^result-version-{job.lower()}$'):
                ci['completed']({**passed,job+'_STAMP':wrong},job,expected)
            other='full' if job=='INTEGRITY' else 'integrity'
            wrong=ci['stamp'](self.env,target,X,'ci',other,event_id)
            with self.assertRaisesRegex(ci['Reject'],f'^result-version-{job.lower()}$'):
                ci['completed']({**passed,job+'_STAMP':wrong},job,expected)
            for key in ('GITHUB_RUN_ID','GITHUB_RUN_ATTEMPT','GITHUB_WORKFLOW_SHA'):
                wrong=ci['stamp']({**self.env,key:'99'},target,X,'ci',job.lower(),event_id)
                with self.assertRaisesRegex(ci['Reject'],f'^result-version-{job.lower()}$'):
                    ci['completed']({**passed,job+'_STAMP':wrong},job,expected)


if __name__ == '__main__':
    unittest.main()