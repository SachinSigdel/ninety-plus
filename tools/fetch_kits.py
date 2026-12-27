#!/usr/bin/env python3
"""Builds app/kits.json: scores-feed team id -> kit image link from TheSportsDB (free test key).

Run now and then (new season, promoted clubs):  python3 tools/fetch_kits.py
A link is kept only when TheSportsDB's own record names the same feed team id, or the same football club name.
The free key allows about 30 requests a minute, so this takes several minutes. Progress is saved as it goes.
"""
import json, os, sys, time, unicodedata, urllib.parse, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'app', 'kits.json')
FEED = 'https://site.api.espn.com/apis/site/v2/sports/soccer'
TSDB = 'https://www.thesportsdb.com/api/v1/json/123'
LEAGUES = ['eng.1', 'esp.1', 'ita.1', 'ger.1', 'fra.1', 'uefa.champions']
TSDB_LEAGUES = ['English Premier League', 'Spanish La Liga', 'Italian Serie A', 'German Bundesliga', 'French Ligue 1']


def get(url, tries=4):
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'kit-list-builder', 'Accept': 'application/json'})
            with urllib.request.urlopen(req, timeout=25) as r:
                return json.loads(r.read().decode('utf-8'))
        except Exception as e:  # rate limit or a hiccup: wait and try again
            wait = 65 if '429' in str(e) else 8
            print(f'  wait {wait}s ({e})', flush=True)
            time.sleep(wait)
    return None


def plain(s):
    s = unicodedata.normalize('NFKD', s or '').encode('ascii', 'ignore').decode().lower()
    words = [w for w in ''.join(c if c.isalnum() else ' ' for c in s).split() if w not in ('fc', 'cf', 'afc', 'ac', 'as', 'sc', 'ssc', 'rc', 'cd', 'ud', 'sv', 'vfl', 'vfb', 'tsg', '1', 'de', 'club')]
    return ' '.join(words)


def take(found, rec, teams):
    """Record rec's kit against the feed team it belongs to, if it clearly is one."""
    if not rec or rec.get('strSport') != 'Soccer' or not rec.get('strEquipment'):
        return None
    eid = str(rec.get('idESPN') or '')
    if eid in teams:
        found[eid] = rec['strEquipment']
        return eid
    if eid in ('', '0'):
        names = {plain(rec.get('strTeam'))} | {plain(a) for a in (rec.get('strTeamAlternate') or '').split(',')}
        names.discard('')
        for tid, t in teams.items():
            if tid not in found and {plain(n) for n in t['names']} & names:
                found[tid] = rec['strEquipment']
                return tid
    return None


def main():
    teams = {}
    for lg in LEAGUES:
        d = get(f'{FEED}/{lg}/teams')
        for x in (d or {}).get('sports', [{}])[0].get('leagues', [{}])[0].get('teams', []):
            t = x['team']
            names = [n for n in dict.fromkeys([t.get('displayName'), t.get('shortDisplayName'), t.get('name'), t.get('nickname'), t.get('location')]) if n]
            teams.setdefault(str(t['id']), {'names': names})
    print(len(teams), 'teams in the feed', flush=True)

    found = {}
    if os.path.exists(OUT):
        found = {k: v for k, v in json.load(open(OUT)).items() if k in teams}

    def save():
        with open(OUT, 'w') as f:
            json.dump(dict(sorted(found.items(), key=lambda kv: int(kv[0]))), f, indent=0)
            f.write('\n')

    for lg in TSDB_LEAGUES:  # ten clubs each on the free key, but in one request
        d = get(f'{TSDB}/search_all_teams.php?l={urllib.parse.quote(lg)}')
        for rec in (d or {}).get('teams') or []:
            take(found, rec, teams)
        time.sleep(2.5)
    save()

    for tid, t in teams.items():
        if tid in found:
            continue
        for name in t['names'][:3]:
            d = get(f'{TSDB}/searchteams.php?t={urllib.parse.quote(name)}')
            time.sleep(2.5)
            got = [take(found, rec, teams) for rec in (d or {}).get('teams') or []]
            if tid in got:
                break
        print(('ok  ' if tid in found else 'none'), tid, t['names'][0], flush=True)
        save()
    save()
    print(len(found), 'of', len(teams), 'teams have a kit image')


if __name__ == '__main__':
    sys.exit(main())
