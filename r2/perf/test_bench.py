import unittest
from report import by_batch, distribution, stats, validate_plan
from run import ROOT, plan, read


class TestBench(unittest.TestCase):
    def test_matrix(self):
        c = read(ROOT/'matrix.json')
        batches = list(plan(c))
        for tag, count in [('solo', 1), ('pair', 2)]:
            covered = []
            for label, jobs in batches:
                if tag != label:
                    continue
                self.assertEqual(len(jobs), count)
                covered.extend((j['level'], j['seconds'], j['width']) for j in jobs)
            expected = [(l, t, w) for l in ('simple','medium','high')
                        for t in (10,20,35,45) for w in (720,1080)]
            self.assertCountEqual(expected, covered)
        self.assertEqual(sum(j['passes'] for tag,b in batches if tag!='smoke' for j in b),60)

    def test_batch_integrity(self):
        rows = read(ROOT/'results/results.json')
        pair = [r for r in rows if r['tag']=='target']
        self.assertEqual(by_batch(pair)[0]['observed_jobs_per_min'], .8338)
        for bad in (pair+pair, pair[:1], [pair[0],dict(pair[1],batch_with_qc_s=111)],
                    [pair[0],dict(pair[1],batch_wall_s=111)]):
            with self.subTest(count=len(bad)), self.assertRaises(ValueError):
                by_batch(bad)
        with self.assertRaises(ValueError):
            stats(pair+pair)

    def test_reuse_integrity(self):
        rows = [r for r in read(ROOT/'results/results.json') if r['tag']=='reuse']
        self.assertEqual(len(by_batch(rows)),3)
        with self.assertRaises(ValueError):
            by_batch(rows[1:])
        with self.assertRaises(ValueError):
            by_batch([rows[0],rows[0]])

    def test_plan_integrity(self):
        rows=[r for r in read(ROOT/'results/results.json') if r['run']=='run1']
        original=read(ROOT/'results/plan.json')
        validate_plan(rows,original)
        for bad in (rows[:-2], rows+rows[:1], [dict(rows[0],width=999)]+rows[1:]):
            with self.assertRaises(ValueError):
                validate_plan(bad,original)
        other=[dict(r,run='another') for r in rows]
        self.assertEqual(len(by_batch(rows+other)),2*len(original))

    def test_no_fake_tail(self):
        self.assertIsNone(distribution([3])['p50'])
        self.assertEqual(distribution([9,5,1,2,3])['p50'],3)
        self.assertIsNone(distribution(list(range(29)))['p95'])
        self.assertEqual(distribution(list(range(1,101)))['p95'],95)

    def test_batch_rate_does_not_double_count_time(self):
        first = dict(run='x',batch='1',tag='pair',level='medium',seconds=10,width=720,
                     batch_wall_s=18, batch_with_qc_s=20,oom_kills=0,error='')
        second = dict(first,width=1080)
        self.assertEqual(by_batch([first,second])[0]['observed_jobs_per_min'],6)
        second['error']='qc'
        self.assertEqual(by_batch([first,second])[0]['observed_jobs_per_min'],3)

    def test_no_pooling_unlike_loads(self):
        r = dict(error='',passes=1,level='medium',width=1080,workers=3,parallel=1,
                 seconds=10,process_wall_s=40,tag='solo')
        groups=stats([r,dict(r,tag='smoke'),dict(r,workers=1),dict(r,passes=2),dict(r,error='qc')])
        self.assertEqual(sorted(g['n'] for g in groups),[1,2])


if __name__=='__main__':
    unittest.main()
