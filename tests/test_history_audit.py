import copy
import json
import tempfile
import unittest
from pathlib import Path

from scripts import history_audit as audit
from scripts.archive import read_models, validate

URL = "https://example.com/whisky"


def bottle(wid, name, **extra):
    return {"id": wid, "name": name, "distilleryId": None, "distilleryIds": [], "ageStatement": "unknown", "ageYears": None, "abv": None,
            "origin": "", "bottler": "", "cask": "", "notes": "", "bottlingType": "unknown", "category": "unknown", "country": "",
            "region": "", "evidence": {}, "identityIssues": [], **extra}


def sample(number, item, scores=(80, 90), prefix="a"):
    return {"id": f"sample-{prefix}{number}", "number": number, "bottle": item, "averagePolicy": "ballots",
            "ratings": [{"memberId": f"member-{index}", "score": score} for index, score in enumerate(scores)]}


def snapshot():
    return validate({
        "schema": 2, "revision": "before",
        "members": [{"id": "member-0", "name": "A", "aliases": []}, {"id": "member-1", "name": "B", "aliases": []}],
        "distilleries": [{"id": "distillery-known", "name": "Known", "aliases": ["Knowne"]}],
        "meetings": [
            {"id": "m1", "date": "2024-01-05", "revision": 2, "samples": [
                sample(1, bottle("w-known", "Known 12", distilleryId="distillery-known", distilleryIds=["distillery-known"],
                                 ageStatement="years", ageYears=12, abv=43)),
                sample(2, bottle("w-blend", "Mystery Blend", identityIssues=["Distillery unknown or undisclosed; brand/bottler is not a substitute."]))]},
            {"id": "m2", "date": "2024-02-02", "revision": 1, "samples": [
                sample(1, bottle("w-blend", "Mystery Blend", identityIssues=["Distillery unknown or undisclosed; brand/bottler is not a substitute."]), (70, 60), "b"),
                sample(2, bottle("w-new", "Fresh 10"), (0, 50), "b")]},
        ],
    })


def proof(quote="Aged 12 years and bottled at 46%"):
    return {"source": URL, "quote": quote}


def decisions(**overrides):
    value = {
        "schema": 1,
        "whiskies": {
            "w-known": {"name": "Known 12", "status": "verified", "fields": {
                "abv": 46, "ageStatement": "years", "ageYears": 12, "category": "single-malt", "bottlingType": "official",
                "country": "Scotland", "region": "Speyside", "distillery": {"kind": "single", "names": ["Knowne"]}},
                "evidence": {name: proof() for name in ("abv", "ageStatement", "ageYears", "category", "bottlingType", "country", "region", "distillery")},
                "accept": ["abv"]},
            "w-blend": {"name": "Mystery Blend", "status": "verified", "fields": {
                "category": "blended", "distillery": {"kind": "blend", "names": [], "reason": "Blend of many distilleries"}},
                "evidence": {"category": proof("A blended Scotch whisky"), "distillery": proof("A blend of malt and grain whiskies")}},
            "w-new": {"name": "Fresh 10", "status": "verified", "fields": {
                "ageStatement": "years", "ageYears": 10, "distillery": {"kind": "single", "names": ["Brand New"]}},
                "evidence": {"ageStatement": proof("10 years old"), "ageYears": proof("10 years old"), "distillery": proof("Distilled at Brand New")}},
        },
    }
    value["whiskies"].update(overrides)
    return value


class ApplyTests(unittest.TestCase):
    def setUp(self):
        self.before = snapshot()
        self.after, self.log = audit.apply(self.before, decisions())

    def outcome(self, wid, group):
        return next(entry["outcome"] for entry in self.log if entry["whiskyId"] == wid and entry["group"] == group)

    def test_gaps_are_filled_cited_and_the_result_stays_valid(self):
        known = self.after["meetings"][0]["samples"][0]["bottle"]
        self.assertEqual((known["category"], known["bottlingType"], known["country"], known["region"]), ("single-malt", "official", "Scotland", "Speyside"))
        self.assertEqual(known["fieldSources"]["category"], URL)
        self.assertEqual(self.outcome("w-known", "category"), "filled")
        read_models(self.after)

    def test_matching_values_are_confirmed_and_get_a_source(self):
        known = self.after["meetings"][0]["samples"][0]["bottle"]
        self.assertEqual(self.outcome("w-known", "age"), "confirmed")
        self.assertEqual((known["ageStatement"], known["ageYears"], known["fieldSources"]["ageYears"]), ("years", 12, URL))

    def test_conflicting_club_value_is_held_back_until_accepted(self):
        value = decisions()
        del value["whiskies"]["w-known"]["accept"]
        held, log = audit.apply(self.before, value)
        self.assertEqual(held["meetings"][0]["samples"][0]["bottle"]["abv"], 43)
        self.assertIn(("w-known", "abv", "discrepancy"), [(entry["whiskyId"], entry["group"], entry["outcome"]) for entry in log])
        keys = [item["key"] for item in audit.findings(held, value, log) if item["severity"] == "BLOCKER"]
        self.assertIn("discrepancy:abv", keys)
        self.assertEqual(self.outcome("w-known", "abv"), "corrected")
        self.assertEqual(self.after["meetings"][0]["samples"][0]["bottle"]["abv"], 46)

    def test_blend_resolves_the_unknown_distillery_issue_with_evidence(self):
        blend = self.after["meetings"][0]["samples"][1]["bottle"]
        self.assertEqual((blend["identityIssues"], blend["distilleryIds"], blend["distilleryId"]), ([], [], None))
        self.assertEqual(blend["evidence"]["distilleryId"]["kind"], "manual")
        self.assertNotIn("missing-distillery", [item["code"] for item in audit.findings(self.after, decisions()) if item["whiskyId"] == "w-blend"])

    def test_every_sample_of_a_whisky_gets_the_same_values(self):
        first, second = (self.after["meetings"][index]["samples"][1 - index]["bottle"] for index in (0, 1))
        self.assertEqual({key: first[key] for key in ("category", "distilleryIds", "evidence", "identityIssues")},
                         {key: second[key] for key in ("category", "distilleryIds", "evidence", "identityIssues")})

    def test_new_distillery_is_created_once_with_a_stable_id(self):
        created = [row for row in self.after["distilleries"] if row["name"] == "Brand New"]
        self.assertEqual(len(created), 1)
        self.assertEqual(created[0]["id"], audit.distillery_id(self.before, "Brand New"))
        self.assertEqual(self.after["meetings"][1]["samples"][1]["bottle"]["distilleryId"], created[0]["id"])
        self.assertEqual(audit.distillery_id(self.before, "Knowne"), "distillery-known")

    def test_reviewed_distillery_aliases_consolidate_ids_without_touching_ballots(self):
        snapshot = copy.deepcopy(self.before)
        snapshot["distilleries"].extend([
            {"id": "distillery-acf960fe96b871d364de", "name": "Midleton", "aliases": []},
            {"id": "distillery-6eee7ffb55b734cb38fb", "name": "New Midleton Distillery", "aliases": []},
            {"id": "distillery-old-midleton", "name": "Old Midleton Distillery", "aliases": []},
        ])
        first = snapshot["meetings"][0]["samples"][0]["bottle"]
        second = snapshot["meetings"][1]["samples"][1]["bottle"]
        first.update(distilleryId="distillery-6eee7ffb55b734cb38fb", distilleryIds=["distillery-6eee7ffb55b734cb38fb"])
        second.update(distilleryId=None, distilleryIds=["distillery-acf960fe96b871d364de", "distillery-6eee7ffb55b734cb38fb"])
        result, _ = audit.apply(snapshot, {"schema": 1, "whiskies": {}})
        names = [row["name"] for row in result["distilleries"]]
        self.assertEqual(names.count("Midleton"), 1)
        self.assertNotIn("New Midleton Distillery", names)
        self.assertIn("Old Midleton Distillery", names)
        midleton = next(row for row in result["distilleries"] if row["name"] == "Midleton")
        self.assertEqual(midleton["id"], "distillery-acf960fe96b871d364de")
        self.assertIn("New Midleton Distillery", midleton["aliases"])
        self.assertEqual(result["meetings"][0]["samples"][0]["bottle"]["distilleryId"], midleton["id"])
        self.assertEqual(result["meetings"][1]["samples"][1]["bottle"]["distilleryIds"], [midleton["id"]])
        self.assertEqual(result["meetings"][1]["samples"][1]["bottle"]["distilleryId"], midleton["id"])
        self.assertEqual(read_models(snapshot)[1]["ratings"], read_models(result)[1]["ratings"])
        self.assertEqual(audit.apply(result, {"schema": 1, "whiskies": {}})[0], result)

    def test_ballots_scores_and_ids_are_untouched_and_pinned(self):
        pins = audit.pin_ballots(self.before)
        self.assertEqual(audit.ballot_drift(self.after, pins), [])
        self.assertEqual(read_models(self.before)[1]["ratings"], read_models(self.after)[1]["ratings"])
        changed = copy.deepcopy(self.after)
        changed["meetings"][0]["samples"][0]["ratings"][0]["score"] = 81
        self.assertEqual(len(audit.ballot_drift(changed, pins)), 1)
        changed["meetings"][0]["revision"] += 1
        self.assertEqual(audit.ballot_drift(changed, pins), [])
        self.assertEqual(len(audit.ballot_drift({**changed, "meetings": changed["meetings"][1:]}, pins)), 1)

    def test_apply_is_idempotent(self):
        again, log = audit.apply(self.after, decisions())
        self.assertEqual(again, self.after)
        self.assertFalse([entry for entry in log if entry["outcome"] in ("filled", "corrected")])

    def test_manual_owner_edits_win(self):
        manual = copy.deepcopy(self.before)
        manual["meetings"][0]["samples"][0]["bottle"].update(manualFields=["abv"], abv=44)
        result, _ = audit.apply(manual, decisions())
        self.assertEqual(result["meetings"][0]["samples"][0]["bottle"]["abv"], 44)

    def test_the_report_measures_changes_against_the_clubs_original_values(self):
        value = decisions()
        value["whiskies"]["w-known"]["club"] = {"abv": 43, "ageStatement": "years", "ageYears": 12, "category": "unknown", "distilleries": ["Knowne"]}
        rows = {(row["group"], row["kind"]): row for row in audit.club_changes(self.after, value)}
        self.assertEqual((rows["abv", "corrected"]["before"], rows["abv", "corrected"]["after"]), (43, 46))
        self.assertEqual(rows["category", "filled"]["after"], "single-malt")
        self.assertNotIn(("age", "corrected"), rows)
        self.assertNotIn(("distillery", "corrected"), rows)
        cleaned, log = audit.apply(self.before, value)
        self.assertIn("| Known 12 | abv | 43 | 46 |", audit.report(cleaned, value, audit.findings(cleaned, value, log), log))


class FindingTests(unittest.TestCase):
    def codes(self, source, value, severity=None):
        return {(item["code"], item["name"]) for item in audit.findings(source, value) if severity in (None, item["severity"])}

    def test_unchecked_whiskies_block(self):
        value = decisions()
        del value["whiskies"]["w-new"]
        self.assertIn(("unchecked", "Fresh 10"), self.codes(audit.apply(snapshot(), value)[0], value, "BLOCKER"))

    def test_whiskies_added_after_the_review_are_outside_it(self):
        value = decisions()
        del value["whiskies"]["w-new"]
        value["scope"] = ["w-known", "w-blend"]
        self.assertFalse({name for _, name in self.codes(snapshot(), value)} & {"Fresh 10"})

    def test_a_clean_archive_has_nothing_unresolved(self):
        cleaned, log = audit.apply(snapshot(), decisions())
        items = audit.findings(cleaned, decisions(), log)
        gaps = {(item["code"], item["name"]) for item in items if item["severity"] in ("BLOCKER", "GAP")}
        self.assertEqual(gaps, {("missing-abv", "Mystery Blend"), ("missing-bottlingType", "Mystery Blend"), ("missing-country", "Mystery Blend"),
                                ("missing-ageStatement", "Mystery Blend"), ("missing-abv", "Fresh 10"), ("missing-category", "Fresh 10"),
                                ("missing-bottlingType", "Fresh 10"), ("missing-country", "Fresh 10")})

    def test_a_blended_scotch_needs_no_single_region(self):
        value = decisions()
        value["whiskies"]["w-blend"]["fields"]["country"] = "Scotland"
        value["whiskies"]["w-blend"]["evidence"]["country"] = proof("A blended Scotch whisky")
        cleaned, log = audit.apply(snapshot(), value)
        codes = {item["code"] for item in audit.findings(cleaned, value, log) if item["name"] == "Mystery Blend"}
        self.assertNotIn("missing-region", codes)
        value["whiskies"]["w-blend"]["fields"]["category"] = "single-malt"
        value["whiskies"]["w-blend"]["accept"] = ["category"]
        cleaned, log = audit.apply(snapshot(), value)
        self.assertIn("missing-region", {item["code"] for item in audit.findings(cleaned, value, log) if item["name"] == "Mystery Blend"})

    def test_researched_but_unprovable_is_not_an_unresolved_gap(self):
        value = decisions()
        value["whiskies"]["w-new"]["unresolved"] = [{"field": field, "why": "No page lists it"} for field in ("abv", "category", "bottlingType", "country")]
        cleaned, log = audit.apply(snapshot(), value)
        items = audit.findings(cleaned, value, log)
        self.assertEqual({item["code"] for item in items if item["name"] == "Fresh 10" and item["severity"] == "UNPROVABLE"},
                         {"missing-abv", "missing-category", "missing-bottlingType", "missing-country"})
        self.assertFalse([item for item in items if item["name"] == "Fresh 10" and item["severity"] in ("BLOCKER", "GAP")])

    def test_nothing_provable_covers_every_missing_field(self):
        value = decisions()
        value["whiskies"]["w-new"]["unresolved"] = [{"field": "all", "why": "No page describes this bottle"}]
        cleaned, log = audit.apply(snapshot(), value)
        items = audit.findings(cleaned, value, log)
        self.assertFalse([item for item in items if item["name"] == "Fresh 10" and item["severity"] in ("BLOCKER", "GAP")])

    def test_age_in_name_must_match_and_duplicates_block_until_acknowledged(self):
        data = snapshot()
        data["meetings"][0]["samples"][0]["bottle"]["ageYears"] = 14
        twin = bottle("w-twin", "Known 12", ageStatement="years", ageYears=12)
        data["meetings"][1]["samples"].append(sample(3, twin, prefix="b"))
        value = decisions()
        value["whiskies"]["w-twin"] = {"status": "unresolved"}
        blockers = self.codes(data, value, "BLOCKER")
        self.assertIn(("age-name-mismatch", "Known 12"), blockers)
        self.assertIn(("duplicate-name", "Known 12"), blockers)
        value["whiskies"]["w-known"]["acknowledge"] = {"age-name-mismatch": "Owner confirmed the bottle was the 14.",
                                                      "duplicate-name": "Two different releases, per the owner."}
        self.assertNotIn(("age-name-mismatch", "Known 12"), self.codes(data, value, "BLOCKER"))

    def test_numbers_that_are_not_ages_are_ignored(self):
        for name in ("Octomore 12.1", "Batch 7", "Cask No. 5 Special", "Talisker 57 North", "Ledaig 1998 Cask 12"):
            self.assertEqual(audit.age_candidates(name), set(), name)
        self.assertEqual(audit.age_candidates("Oban 14"), {14})
        self.assertEqual(audit.age_candidates("Glen 10 yr Cask Strength"), {10})

    def test_issue_can_be_resolved_with_a_written_reason(self):
        data = snapshot()
        data["meetings"][0]["samples"][0]["bottle"]["identityIssues"] = ["Verify producer/spelling."]
        value = decisions()
        self.assertIn(("open-issue", "Known 12"), self.codes(data, value, "BLOCKER"))
        value["whiskies"]["w-known"]["resolveIssues"] = [{"match": "producer/spelling", "why": "Spelling confirmed on the producer's site."}]
        self.assertNotIn(("open-issue", "Known 12"), self.codes(audit.apply(data, value)[0], value, "BLOCKER"))


class PublishedOverlayTests(unittest.TestCase):
    def pinned(self):
        value = decisions()
        value["ballots"] = audit.pin_ballots(snapshot())
        return value

    def test_a_portal_snapshot_is_cleaned_but_keeps_its_publication_identity(self):
        portal = snapshot()
        portal["revision"] = "job-123"
        cleaned = audit.clean_published(portal, self.pinned())
        self.assertEqual(cleaned["revision"], "job-123")
        self.assertEqual(cleaned["meetings"][0]["samples"][0]["bottle"]["category"], "single-malt")
        self.assertEqual(read_models(portal)[1]["ratings"], read_models(cleaned)[1]["ratings"])

    def test_whiskies_the_review_never_saw_pass_through_unchanged(self):
        portal = snapshot()
        portal["meetings"].append({"id": "m3", "date": "2024-03-01", "revision": 1, "samples": [sample(1, bottle("w-later", "Later 15"), prefix="c")]})
        cleaned = audit.clean_published(portal, self.pinned())
        self.assertEqual(cleaned["meetings"][2]["samples"][0]["bottle"], portal["meetings"][2]["samples"][0]["bottle"])

    def test_a_new_whiskys_origin_is_written_the_clubs_way(self):
        portal = snapshot()
        portal["meetings"].append({"id": "m3", "date": "2024-03-01", "revision": 1, "samples": [
            sample(1, bottle("w-later", "Later 15", origin=" irish ", country="Ireland"), prefix="c")]})
        cleaned = audit.clean_published(portal, self.pinned())
        self.assertEqual(cleaned["meetings"][2]["samples"][0]["bottle"]["origin"], "Ireland")

    def test_an_edited_meeting_may_change_but_a_silently_altered_one_may_not(self):
        portal = snapshot()
        portal["meetings"][0]["samples"][0]["ratings"][0]["score"] = 99
        with self.assertRaises(ValueError):
            audit.clean_published(portal, self.pinned())
        portal["meetings"][0]["revision"] += 1
        audit.clean_published(portal, self.pinned())

    def test_a_removed_meeting_does_not_stop_publication(self):
        portal = snapshot()
        portal["meetings"] = portal["meetings"][1:]
        audit.clean_published(portal, self.pinned())

    def test_publish_layers_the_review_only_when_a_decisions_file_exists(self):
        import json
        import tempfile
        from pathlib import Path
        from unittest.mock import patch

        from scripts import publish

        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "decisions.json"
            with patch.object(publish, "DECISIONS", path):
                portal = snapshot()
                self.assertIs(publish.reviewed(portal), portal)
                path.write_text(json.dumps(self.pinned()), encoding="utf-8")
                self.assertEqual(publish.reviewed(portal)["meetings"][0]["samples"][0]["bottle"]["country"], "Scotland")


class OriginTests(unittest.TestCase):
    def origin(self, **fields):
        return audit.tidy_origin(bottle("w", "W", **fields))

    def test_spellings_become_the_clubs_labels(self):
        self.assertEqual(self.origin(origin="Amercian", country="United States", category="single-malt"), "American")
        self.assertEqual(self.origin(origin="irish", country="Ireland"), "Ireland")
        self.assertEqual(self.origin(origin="  Speyside ", country="Scotland", region="Speyside"), "Speyside")

    def test_a_blank_origin_comes_from_the_cleaned_facts(self):
        self.assertEqual(self.origin(country="Scotland", region="Islands", category="single-malt", distilleryIds=["d"]), "Island")
        self.assertEqual(self.origin(country="Scotland", category="blended"), "Blend")
        self.assertEqual(self.origin(country="United States", category="bourbon"), "Bourbon")
        self.assertEqual(self.origin(country="Japan"), "Japan")
        self.assertEqual(self.origin(), "")

    def test_a_region_label_follows_the_cited_region(self):
        self.assertEqual(self.origin(origin="Highland", country="Scotland", region="Islands", category="single-malt", distilleryIds=["d"]), "Island")
        self.assertEqual(self.origin(origin="Highland", country="Scotland", region="Highland", category="blended"), "Blend")
        self.assertEqual(self.origin(origin="Speyside", country="Scotland", region="Speyside", category="blended-malt", distilleryIds=["d"]), "Speyside")
        self.assertEqual(self.origin(origin="Bourbon", country="United States", category="rye"), "American")

    def test_a_label_the_facts_do_not_cover_is_kept(self):
        self.assertEqual(self.origin(origin="Spain", country="Spain"), "Spain")
        self.assertEqual(self.origin(origin="Highland", country="Scotland"), "Highland")
        self.assertEqual(self.origin(origin="Speyside"), "Speyside")

    def test_tidying_twice_changes_nothing(self):
        item = bottle("w", "W", origin="Highland", country="Scotland", region="Islands", category="single-malt", distilleryIds=["d"])
        item["origin"] = audit.tidy_origin(item)
        self.assertEqual(audit.tidy_origin(item), item["origin"])


class OwnerDecisionTests(unittest.TestCase):
    def merged(self):
        source = snapshot()
        source["meetings"].append({"id": "m3", "date": "2024-03-01", "revision": 1, "samples": [
            sample(1, bottle("w-twin", "Known 12 again", distilleryId="distillery-known", distilleryIds=["distillery-known"],
                             ageStatement="years", ageYears=12, abv=43), (88, 77), "c")]})
        value = decisions()
        value["whiskies"]["w-twin"] = {"name": "Known 12 again", "status": "verified", "fields": {}, "evidence": {},
                                       "mergeInto": {"id": "w-known", "why": "The same bottle tasted twice."}}
        value["ballots"] = audit.pin_ballots(validate(source))
        value["merges"] = audit.merge_map(source, value)
        return validate(source), value

    def test_the_clubs_abv_is_kept_and_sources_only_fill_blanks(self):
        value = decisions()
        value["keepClub"] = ["abv"]
        value["whiskies"]["w-new"]["fields"]["abv"] = 40
        value["whiskies"]["w-new"]["evidence"]["abv"] = proof("Bottled at 40% abv")
        cleaned, log = audit.apply(snapshot(), value)
        self.assertEqual(cleaned["meetings"][0]["samples"][0]["bottle"]["abv"], 43)
        self.assertEqual(cleaned["meetings"][1]["samples"][1]["bottle"]["abv"], 40)
        outcomes = {(entry["whiskyId"], entry["group"]): entry["outcome"] for entry in log}
        self.assertEqual((outcomes["w-known", "abv"], outcomes["w-new", "abv"]), ("club-kept", "filled"))
        self.assertEqual([item for item in audit.findings(cleaned, value, log) if item["severity"] in ("BLOCKER", "GAP") and item["code"] == "discrepancy"], [])
        self.assertNotIn("abv", cleaned["meetings"][0]["samples"][0]["bottle"]["fieldSources"])
        self.assertIn("Club values kept where a source differs", audit.report(cleaned, value, audit.findings(cleaned, value, log), log))

    def test_a_rename_changes_the_name_only_and_is_not_stale(self):
        value = decisions()
        value["whiskies"]["w-new"]["rename"] = {"to": "Fresh 10 Year", "why": "Owner decision."}
        cleaned, log = audit.apply(snapshot(), value)
        self.assertEqual(cleaned["meetings"][1]["samples"][1]["bottle"]["name"], "Fresh 10 Year")
        self.assertEqual(audit.apply(cleaned, value)[0], cleaned)
        self.assertEqual([item for item in audit.findings(cleaned, value, log) if item["code"] == "stale-name"], [])
        value["whiskies"]["w-new"]["rename"] = {"to": "Fresh 10 Year", "why": "x"}
        self.assertTrue(audit.decision_problems(value, snapshot()))

    def test_a_merge_moves_a_tasting_to_the_kept_whisky_without_touching_ballots(self):
        source, value = self.merged()
        cleaned, _ = audit.apply(source, value)
        self.assertEqual([sample["bottle"]["id"] for sample in cleaned["meetings"][2]["samples"]], ["w-known"])
        self.assertEqual([sample["ratings"] for meeting in source["meetings"] for sample in meeting["samples"]],
                         [sample["ratings"] for meeting in cleaned["meetings"] for sample in meeting["samples"]])
        self.assertEqual(audit.ballot_drift(cleaned, value["ballots"], value["merges"]), [])
        self.assertEqual(len(audit.ballot_drift(cleaned, value["ballots"])), 1)
        self.assertEqual(audit.decision_problems(value, cleaned), [])
        self.assertEqual(audit.apply(cleaned, value)[0], cleaned)
        self.assertEqual(audit.merge_map(cleaned, value), value["merges"])
        self.assertEqual([item for item in audit.findings(cleaned, value) if item["whiskyId"] in ("w-known", "w-twin") and item["severity"] in ("BLOCKER", "GAP")], [])

    def test_a_merge_must_name_another_whisky_that_is_kept(self):
        source, value = self.merged()
        value["whiskies"]["w-twin"]["mergeInto"]["id"] = "w-twin"
        self.assertTrue(audit.decision_problems(value, source))
        value["whiskies"]["w-twin"]["mergeInto"]["id"] = "w-nowhere"
        self.assertTrue(audit.decision_problems(value, source))


NOTE = {"tags": ["honey", "pear", "oak"], "source": "https://producer.example/notes", "match": "exact",
        "quote": "Nose: honey and ripe pear. Finish: gentle oak, no smoke."}


class FlavourTests(unittest.TestCase):
    def flavoured(self, **changes):
        value = decisions()
        value["whiskies"]["w-blend"]["flavour"] = {**NOTE, **changes}
        return value

    def blends(self, result):
        return [item["bottle"] for meeting in result["meetings"] for item in meeting["samples"] if item["bottle"]["id"] == "w-blend"]

    def test_tags_are_the_portal_vocabulary_words_the_quote_names_without_negations(self):
        self.assertEqual(audit.flavour_tags(NOTE["quote"]), ["honey", "pear", "oak"])
        self.assertEqual(audit.flavour_tags("Palate: isn't peaty, without smoke; a hint of mint and pecan."), [])

    def test_a_cited_note_fills_a_whisky_with_no_sourced_flavour(self):
        after, log = audit.apply(snapshot(), self.flavoured())
        for blend in self.blends(after):
            self.assertEqual((blend["flavourTags"], blend["flavourSources"], blend["fieldSources"]["flavourTags"]), (NOTE["tags"], [NOTE["source"]], NOTE["source"]))
        self.assertIn(("w-blend", "flavour", "filled"), [(entry["whiskyId"], entry["group"], entry["outcome"]) for entry in log])
        tasting = next(row for row in read_models(after)[0]["tastings"] if row["whiskyId"] == "w-blend")
        self.assertEqual((tasting["profile"], tasting["source"], tasting["sourceKind"]),
                         ({"Sweet": ["honey"], "Fruit": ["pear"], "Oak": ["oak"]}, NOTE["source"], "Verified research"))
        again, log = audit.apply(after, self.flavoured())
        self.assertEqual(again, after)
        self.assertEqual([entry["outcome"] for entry in log if entry["group"] == "flavour"], ["confirmed"])

    def test_the_clubs_notes_its_picked_tags_an_existing_profile_and_portal_research_win(self):
        for change in ({"notes": "Dried fig"}, {"manualFields": ["flavourTags"], "flavourTags": ["fig"], "flavourSources": ["https://steve.example/"]},
                       {"profile": {"Fruit": ["fig"]}, "source": "https://shop.example/", "sourceKind": "Retailer"},
                       {"flavourTags": ["fig"], "flavourSources": ["https://portal.example/"]}):
            before = snapshot()
            for blend in self.blends(before):
                blend.update(copy.deepcopy(change))
            after, _ = audit.apply(before, self.flavoured())
            self.assertEqual([blend.get("flavourTags") for blend in self.blends(after)], [change.get("flavourTags")] * 2, change)

    def test_a_later_review_may_refresh_the_note_it_wrote(self):
        after, _ = audit.apply(snapshot(), self.flavoured())
        again, log = audit.apply(after, self.flavoured(tags=["vanilla"], quote="Palate: soft vanilla.", source="https://producer.example/v2"))
        self.assertEqual([(blend["flavourTags"], blend["fieldSources"]["flavourTags"]) for blend in self.blends(again)], [(["vanilla"], "https://producer.example/v2")] * 2)
        self.assertEqual([entry["outcome"] for entry in log if entry["group"] == "flavour"], ["corrected"])

    def test_flavour_decisions_must_be_cited_and_named_by_the_quote(self):
        self.assertEqual(audit.decision_problems(self.flavoured(), snapshot()), [])
        problems = " ".join(audit.decision_problems(self.flavoured(tags=["honey", "smoke"], source="http://producer.example/", match="similar"), snapshot()))
        for expected in ("flavour needs an HTTPS source", "flavour tags must be vocabulary words the quote names", "flavour match must be exact or expression"):
            self.assertIn(expected, problems)
        value = self.flavoured()
        value["whiskies"]["w-blend"]["flavour"] = {"unresolved": "?"}
        self.assertIn("flavour needs cited tags or a reason", " ".join(audit.decision_problems(value, snapshot())))

    def test_import_derives_tags_from_the_quote_and_changes_nothing_else(self):
        rows = [{"whiskyId": "w-blend", "status": "found", "match": "exact", "source": NOTE["source"], "quote": NOTE["quote"], "tags": ["chocolate"]},
                {"whiskyId": "w-new", "status": "unresolved", "why": "Single cask with no published note"},
                {"whiskyId": "w-known", "status": "found", "match": "exact", "source": NOTE["source"], "quote": "Lovely stuff, very drinkable."}]
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "flavour.json"
            path.write_text(json.dumps({"results": rows}))
            value = audit.import_flavour(snapshot(), decisions(), [path])
        blend = value["whiskies"]["w-blend"]
        self.assertEqual(blend.pop("flavour"), {key: NOTE[key] for key in ("tags", "source", "quote", "match")})
        self.assertEqual(blend, decisions()["whiskies"]["w-blend"])
        self.assertEqual(value["whiskies"]["w-new"]["flavour"], {"unresolved": "Single cask with no published note"})
        self.assertIn("unresolved", value["whiskies"]["w-known"]["flavour"])
        self.assertEqual(audit.decision_problems(value, snapshot()), [])

    def test_a_note_missing_from_its_page_is_dropped_and_reported(self):
        value = self.flavoured()
        value["verification"] = {"results": {"w-blend:flavour": "quote-not-found"}}
        self.assertEqual(audit.prune_unverified(value), ["w-blend:flavour"])
        after, log = audit.apply(snapshot(), value)
        self.assertEqual([blend.get("flavourTags") for blend in self.blends(after)], [None, None])
        text = audit.report(after, value, audit.findings(after, value, log), log)
        self.assertIn("0 cited, 1 with no published note found", text)
        self.assertIn("| Mystery Blend | The quoted tasting note was not found", text)


class CommittedHistoryTests(unittest.TestCase):
    """The checked-in history must stay clean; this is the gate CI runs on every change."""

    def setUp(self):
        self.source = json.loads(audit.ARCHIVE.read_text(encoding="utf-8"))
        self.value = json.loads(audit.DECISIONS.read_text(encoding="utf-8"))

    def test_nothing_is_unresolved(self):
        items = audit.findings(self.source, self.value)
        self.assertEqual([(item["code"], item["name"]) for item in items if item["severity"] in ("BLOCKER", "GAP")], [])

    def test_decisions_are_well_formed_and_cite_sources(self):
        self.assertEqual(audit.decision_problems(self.value, self.source), [])

    def test_ballots_match_the_reviewed_pins(self):
        self.assertEqual(audit.ballot_drift(self.source, self.value["ballots"], self.value.get("merges")), [])

    def test_the_committed_archive_is_already_cleaned(self):
        self.assertEqual(audit.apply(self.source, self.value)[0], self.source)


class LedgerTests(unittest.TestCase):
    def test_decisions_require_https_sources_and_quotes(self):
        value = decisions()
        self.assertEqual(audit.decision_problems(value, snapshot()), [])
        value["whiskies"]["w-known"]["evidence"]["abv"] = {"source": "http://example.com", "quote": "46%"}
        value["whiskies"]["w-new"]["fields"]["category"] = "single-malt"
        problems = " ".join(audit.decision_problems(value, snapshot()))
        for expected in ("abv needs an HTTPS source", "abv needs a quote", "category has no evidence"):
            self.assertIn(expected, problems)

    def test_quotes_are_found_despite_markup_case_and_ellipses(self):
        page = audit.normal("<p>Bottled at <b>46%</b> ABV &amp; aged   for&nbsp;12 years \u2013 a classic.</p><script>var x = 'ignored';</script>")
        self.assertTrue(audit.quote_in_page("bottled at 46% abv & aged for 12 years", page))
        self.assertTrue(audit.quote_in_page("Bottled at 46% ... aged for 12 years", page))
        self.assertFalse(audit.quote_in_page("bottled at 43%", page))
        self.assertFalse(audit.quote_in_page("var x = 'ignored'", page))

    def test_quotes_missing_from_the_page_send_the_field_back_to_unresolved(self):
        value = decisions()
        known = value["whiskies"]["w-known"]
        known["fields"].update({"ageStatement": "years", "ageYears": 12})
        known["evidence"].update({"ageStatement": {"source": "https://example.org/a", "quote": "aged 12 years"},
                                  "ageYears": {"source": "https://example.org/a", "quote": "aged 12 years"}})
        value["verification"] = {"results": {"w-known:abv": "match", "w-known:ageYears": "quote-not-found", "w-known:ageStatement": "match",
                                             "w-new:abv": "http-403"}}
        dropped = audit.prune_unverified(value)
        self.assertEqual(sorted(dropped), ["w-known:ageStatement", "w-known:ageYears"])
        self.assertNotIn("ageYears", known["fields"])
        self.assertEqual({item["field"] for item in known["unresolved"]}, {"ageStatement", "ageYears"})
        self.assertIn("w-known:abv", value["verification"]["results"])
        self.assertEqual(audit.prune_unverified(value), [])

    def test_private_hosts_are_never_fetched(self):
        self.assertEqual(audit.page_text("http://example.com/")[1], "blocked")
        self.assertEqual(audit.page_text("https://localhost/")[1], "blocked")

    def test_research_import_keeps_owner_curation(self):
        import json
        import tempfile
        from pathlib import Path

        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "batch.json"
            path.write_text(json.dumps({"results": [{"whiskyId": "w-new", "status": "partial", "fields": {}, "evidence": {}, "unresolved": []}]}))
            value = {"schema": 1, "whiskies": {"w-new": {"accept": ["abv"], "acknowledge": {"x": "kept for the owner"}}}}
            merged = audit.import_research(snapshot(), value, [path])["whiskies"]["w-new"]
        self.assertEqual((merged["accept"], merged["status"], merged["name"]), (["abv"], "partial", "Fresh 10"))
        self.assertEqual(merged["club"]["ageStatement"], "unknown")

    def test_a_gap_batch_adds_to_what_earlier_research_proved(self):
        import json
        import tempfile
        from pathlib import Path

        earlier = {"status": "verified", "notes": "First pass.",
                   "fields": {"abv": 46}, "evidence": {"abv": {"source": "https://a.example/", "quote": "46% ABV"}},
                   "unresolved": [{"field": "bottlingType", "why": "No page said."}, {"field": "region", "why": "Unclear."}]}
        gap = {"whiskyId": "w-new", "status": "verified", "notes": "Gap pass.",
               "fields": {"bottlingType": "official"},
               "evidence": {"bottlingType": {"source": "https://b.example/", "quote": "Distillery bottling"}},
               "unresolved": [{"field": "category", "why": "Still unclear."}]}
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "gap.json"
            path.write_text(json.dumps({"results": [gap]}))
            merged = audit.import_research(snapshot(), {"schema": 1, "whiskies": {"w-new": earlier}}, [path])["whiskies"]["w-new"]
        self.assertEqual(merged["fields"], {"abv": 46, "bottlingType": "official"})
        self.assertEqual(set(merged["evidence"]), {"abv", "bottlingType"})
        self.assertEqual([item["field"] for item in merged["unresolved"]], ["region", "category"])
        self.assertEqual((merged["status"], merged["notes"]), ("verified", "First pass. | Gap pass."))


if __name__ == "__main__":
    unittest.main()
