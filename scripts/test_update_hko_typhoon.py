import unittest
from datetime import datetime, timedelta, timezone
from update_hko_typhoon import SOURCE, snapshot

NOW = datetime(2026, 12, 29, 6, 0, tzinfo=timezone.utc)
EMPTY = '<?xml version="1.0"?><TropicalCycloneList></TropicalCycloneList>'


def track_url(sid):
    return f'https://www.weather.gov.hk/wxinfo/currwx/hko_tctrack_{sid}.xml'


def listed(sid):
    # Shape verified against HKO's official archived tc_list.xml, 20260901-1035.
    return f'''<TropicalCyclone><TropicalCycloneID>{sid}</TropicalCycloneID>
    <TropicalCycloneChineseName>測試</TropicalCycloneChineseName>
    <TropicalCycloneEnglishName>TEST</TropicalCycloneEnglishName>
    <TropicalCycloneURL>{track_url(sid).replace('https:', 'http:')}</TropicalCycloneURL>
    </TropicalCyclone>'''


def listing(*ids):
    return '<TropicalCycloneList>' + ''.join(map(listed, ids)) + '</TropicalCycloneList>'


def track(sid):
    # Synthetic coordinates/times, same hierarchy as HKO hko_tctrack_2634.xml.
    return f'''<TropicalCycloneTrack tcid="{sid}"><BulletinHeader>
    <BulletinTime>2026-12-28T00:00:00+08:00</BulletinTime></BulletinHeader>
    <WeatherReport><TropicalCycloneName>TEST {sid}</TropicalCycloneName>
    <AnalysisInformation><Intensity>Tropical Depression</Intensity><MaximumWind>45km/h</MaximumWind>
    <Time>2026-12-27T15:00:00+00:00</Time><Latitude>20.00N</Latitude><Longitude>120.00E</Longitude>
    </AnalysisInformation></WeatherReport></TropicalCycloneTrack>'''


def fetch(mapping):
    def get(url):
        value = mapping[url]
        if isinstance(value, Exception):
            raise value
        return value
    return get


def good_active():
    return snapshot({}, fetch({SOURCE: listing(1, 2), track_url(1): track(1), track_url(2): track(2)}), NOW)


class SnapshotTests(unittest.TestCase):
    def test_valid_empty_unchanged_refreshes_check_not_content_time(self):
        old = snapshot({}, fetch({SOURCE: EMPTY}), NOW)
        self.assertTrue(old['ok'])
        self.assertEqual(old['status'], 'no-active-system')
        self.assertIsNone(old['sourceUpdatedAt'])
        recent = snapshot(old, fetch({SOURCE: EMPTY}), NOW + timedelta(minutes=5))
        self.assertEqual(old, recent)
        later = snapshot(old, fetch({SOURCE: EMPTY}), NOW + timedelta(hours=6, minutes=5))
        self.assertEqual(later['updatedAt'], old['updatedAt'])
        self.assertEqual(later['lastSuccessfulCheckAt'], (NOW + timedelta(hours=6, minutes=5)).isoformat())
        self.assertIsNone(later['sourceUpdatedAt'])

    def test_valid_active_old_bulletin_separate_fresh_check(self):
        old = good_active()
        self.assertTrue(old['ok'])
        self.assertEqual([s['id'] for s in old['storms']], ['1', '2'])
        self.assertEqual(old['sourceUpdatedAt'], '2026-12-28T00:00:00+08:00')
        self.assertEqual(old['lastSuccessfulCheckAt'], NOW.isoformat())
        self.assertNotEqual(old['sourceUpdatedAt'], old['lastSuccessfulCheckAt'])

    def test_bad_http_200_does_not_erase_active_or_advance_check(self):
        old = good_active()
        for invalid in ['<TropicalCycloneList>', '<html/>', '<rss/>',
                        '<TropicalCycloneList><unexpected/></TropicalCycloneList>',
                        '<TropicalCycloneList>upstream error</TropicalCycloneList>']:
            with self.subTest(invalid=invalid):
                result = snapshot(old, fetch({SOURCE: invalid}), NOW + timedelta(hours=1))
                self.assertFalse(result['ok'])
                self.assertEqual(result['storms'], old['storms'])
                self.assertEqual(result['sourceUpdatedAt'], old['sourceUpdatedAt'])
                self.assertEqual(result['lastSuccessfulCheckAt'], old['lastSuccessfulCheckAt'])
                self.assertEqual(result['updatedAt'], old['updatedAt'])
                self.assertTrue(result['errors'])

    def test_failed_or_partial_child_retains_complete_previous_list(self):
        old = good_active()
        for invalid in [TimeoutError('temporary error'), '<TropicalCycloneTrack',
                        track(3), track(2).replace('<Latitude>20.00N</Latitude>', ''),
                        '<TropicalCycloneTrack tcid="2"/>']:
            with self.subTest(invalid=invalid):
                result = snapshot(old, fetch({SOURCE: listing(1, 2), track_url(1): track(1), track_url(2): invalid}), NOW + timedelta(hours=1))
                self.assertFalse(result['ok'])
                self.assertEqual(result['storms'], old['storms'])
                self.assertEqual(result['lastSuccessfulCheckAt'], old['lastSuccessfulCheckAt'])

    def test_malformed_coordinates_fail_closed(self):
        old = good_active()
        for invalid in ['20.00N ERROR', '20.00E', '91N', '-20.00N', 'NaN']:
            modified = track(1).replace('20.00N', invalid)
            result = snapshot(old, fetch({SOURCE: listing(1), track_url(1): modified}), NOW)
            self.assertFalse(result['ok'])
            self.assertEqual(result['storms'], old['storms'])

    def test_coordinate_zero_and_hemisphere_signs(self):
        modified = track(1).replace('20.00N', '0.00N').replace('120.00E', '170.00W')
        result = snapshot({}, fetch({SOURCE: listing(1), track_url(1): modified}), NOW)
        self.assertTrue(result['ok'])
        self.assertEqual(result['storms'][0]['points'][0]['lat'], 0)
        self.assertEqual(result['storms'][0]['points'][0]['lon'], -170)

    def test_recovery_clears_error_only_after_complete_valid_fetch(self):
        old = good_active()
        failed = snapshot(old, fetch({SOURCE: TimeoutError('offline')}), NOW + timedelta(minutes=5))
        self.assertFalse(failed['ok'])
        recovered = snapshot(failed, fetch({SOURCE: EMPTY}), NOW + timedelta(minutes=6))
        self.assertTrue(recovered['ok'])
        self.assertEqual(recovered['storms'], [])
        self.assertEqual(recovered['status'], 'no-active-system')
        self.assertIsNone(recovered['sourceUpdatedAt'])
        self.assertEqual(recovered['lastSuccessfulCheckAt'], (NOW + timedelta(minutes=6)).isoformat())

    def test_initial_failure_not_proof_of_no_storm(self):
        result = snapshot({}, fetch({SOURCE: '<html/>'}), NOW)
        self.assertFalse(result['ok'])
        self.assertEqual(result['status'], 'unknown')
        self.assertIsNone(result['lastSuccessfulCheckAt'])

    def test_duplicate_or_wrong_track_link_rejected(self):
        for invalid in [listing(1, 1), listing(1).replace('hko_tctrack_1.xml', 'hko_tctrack_2.xml'),
                        listing(1).replace('www.weather.gov.hk', 'example.test')]:
            result = snapshot({}, fetch({SOURCE: invalid}), NOW)
            self.assertFalse(result['ok'])
            self.assertIsNone(result['lastSuccessfulCheckAt'])

    def test_legacy_without_validated_check_does_not_invent_success_on_failure(self):
        legacy = good_active()
        del legacy['lastSuccessfulCheckAt']
        failed = snapshot(legacy, fetch({SOURCE: '<html/>'}), NOW)
        self.assertIsNone(failed['lastSuccessfulCheckAt'])
        self.assertFalse(failed['ok'])
        self.assertEqual(failed['storms'], legacy['storms'])
        verified = snapshot(legacy, fetch({SOURCE: listing(1, 2), track_url(1): track(1), track_url(2): track(2)}), NOW)
        self.assertEqual(verified['lastSuccessfulCheckAt'], NOW.isoformat())
        self.assertEqual(verified['updatedAt'], legacy['updatedAt'])


if __name__ == '__main__':
    unittest.main()
