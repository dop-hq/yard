"""The content export: what of prompts, outputs and sessions a public demo gets, and what is taken out."""

from __future__ import annotations

import json
import random
import re
import time
from pathlib import Path
from typing import Any

import pytest
from dopflow.engine import truncate_tail
from dopflow.plugin import read_wave
from simulated_wave import WAVE, write_wave
from typer.testing import CliRunner, Result

from dop_yard.cli import app
from dop_yard.details import ATTEMPT_BYTES, TEXT_CHARS, Scrubber, detail_of
from dop_yard.recording import public_reason, recording

RUN = "20261221-1700-14dd"


@pytest.mark.parametrize(
    ("text", "public"),
    [
        ("open /home/someone/work/repo/a.py:12", "open …/a.py:12"),
        ("file:///home/someone/a.py", "file://…/a.py"),
        ("cd /home/someone && ls", "cd ~ && ls"),
        ('{"cwd": "/Users/someone/x y"}', '{"cwd": "…/x y"}'),
        ("~/.config/dop/policy.yaml", "…/policy.yaml"),
        ("/tmp/claude-1000/scratch/out.txt", "…/out.txt"),
        (r"C:\Users\someone\a.py", "[path]"),
        (r"C:\\Users\\someone\\a.py", "[path]"),
        ("projects/-home-someone-work/x", "projects/[path]/x"),
        ("mail someone@example.com now", "mail [address] now"),
        ("http://10.1.2.3:80 and http://127.0.0.1:80", "http://[host]:80 and http://127.0.0.1:80"),
        ("sk-ant-REDACTED", "[key]"),
        ("Authorization: Bearer abcdefgh12345", "Authorization[key]"),
        ("API_KEY=abcdef123456 run", "[key] run"),
        ('"password": "hunter2222"', '"[key]"'),
        ("https://me:hunter22@host.example/x", "https://[key]@host.example/x"),
        ("0123456789abcdef0123456789abcdef", "[key]"),
        ("AWS_SECRET_ACCESS_KEY=abcd/efgh+ijkl", "[key]"),
        ("SECRET_KEY: hunter2222", "[key]"),
        ("DB_PWD='hunter2222'", "[key]'"),
        (r"{\"password\": \"hunter2222\"}", r"{\"[key]\"}"),
        ("Authorization: Basic dXNlcjpwYXNz", "Authorization[key]"),
        ("redis://:hunter22@cache/0", "redis://[key]@cache/0"),
        ("wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", "[key]"),
        (r"a\nsk-abcdefgh1234\nb", r"a\n[key]\nb"),
        (r"a\n/tmp/x/out.txt\tb", r"a\n…/out.txt\tb"),
        ("to 2001:db8::7 and fe80::1, not ::1", "to [host] and [host], not ::1"),
        ("at 12:30:45 in test_a.py::test_x", "at 12:30:45 in test_a.py::test_x"),
        ("total_tokens: 1234567", "total_tokens: 1234567"),
        ('"tokens": 1234567, "a": 1', '"tokens": 1234567, "a": 1'),
        ("password=123456-abcdef", "[key]"),
        ("token: 12345678", "[key]"),
        (r'PASSWORD="ab\"cd\\efgh" next', '[key]" next'),
        (r"PASSWORD=abc\new12345 next", "[key] next"),
        (r"{\"secret\": \"ab c\\d\"}", r"{\"[key]\"}"),
        ("AccountKey=abcdefgh12345678==", "[key]"),
        ('password = """hunter2222"""', '[key]"""'),
        ("password = '''hunter2222'''", "[key]'''"),
        (r"password=\hunter2222 next", "[key] next"),
        (r"password=\\\hunter2222 next", "[key] next"),
        ("password=\"'hunter2222'\"", '[key]"'),
        ('token = ""', 'token = ""'),
        ("SIGNING_KEY: 98765432", "[key]"),
        ("x=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", "x=[key]"),
        (r"C:\someone and D\someone", r"[path] and D\[name]"),
        ("monkey: bananas and keyboard=qwertz1", "monkey: bananas and keyboard=qwertz1"),
        ("-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----", "[key]"),
        ("https://x.example/?hint=jane.doe%40example.com&n=1", "https://x.example/?hint=[address]&n=1"),
        ("Someone wrote it, SOMEONE did", "[name] wrote it, [name] did"),
        ("\x1b[31mred\x1b[0m \x07bell\u202e", "red bell"),
        ("tests/test_a.py::test_x passed, src/a/b.py", "tests/test_a.py::test_x passed, src/a/b.py"),
        ("@pytest.mark.parametrize 42 tokens: 1200", "@pytest.mark.parametrize 42 tokens: 1200"),
    ],
)
def test_scrubber_takes_out_what_names_a_machine_or_a_person(text: str, public: str) -> None:
    assert Scrubber(["someone"])(text) == public


def test_the_recording_holds_no_content_unless_asked(tmp_path: Path) -> None:
    write_wave(tmp_path)
    assert "details" not in recording(tmp_path, WAVE)


def test_every_attempt_has_its_content(tmp_path: Path) -> None:
    write_wave(tmp_path)
    data = recording(tmp_path, WAVE, Scrubber([]))
    keys = ("lane", "flow", "step_id", "started_at")
    assert [[d[k] for k in keys] for d in data["details"]] == [[a[k] for k in keys] for a in data["attempts"]]
    parked = next(d for d in data["details"] if d["lane"] == RUN and d["step_id"] == "implement")
    assert parked["input_kind"] == "prompt"
    assert "Give every tile a stable address" in parked["input"]
    assert parked["outputs"][0]["key"] == "task.park"
    assert [step["kind"] for step in parked["session"]] == ["session", *["tool"] * 4, "text", "result"]
    review = next(d for d in data["details"] if d["step_id"] == "review" and "medium" in d["outputs"][0]["text"])
    assert review["outputs"][0]["text"].startswith("medium · contours.py:12 · An empty grid raises\n")
    gate = next(d for d in data["details"] if d["step_id"] == "gate" and d["exit_code"] == 1)
    assert gate["session"][0]["kind"] == "raw"
    assert "1 failed" in gate["session"][0]["text"]


def test_content_passes_the_scrubber_and_stays_within_its_size(tmp_path: Path) -> None:
    write_wave(tmp_path)
    log = tmp_path / RUN / "logs" / "unit_plan-1.jsonl"
    text = "look at /home/someone/secret.txt " + "é" * 9000
    line = {"type": "assistant", "message": {"content": [{"type": "text", "text": text}]}}
    log.write_text("\n".join([json.dumps(line, ensure_ascii=False)] * 60), encoding="utf-8")
    (tmp_path / RUN / "artifacts" / "unit_plan-1.md").write_text("ask someone@example.com", encoding="utf-8")
    scrub = Scrubber([])
    data = recording(tmp_path, WAVE, scrub)
    plan = next(d for d in data["details"] if d["lane"] == RUN and d["step_id"] == "plan")
    assert plan["input"] == "ask [address]"
    assert "/home" not in json.dumps(plan)
    assert plan["session"][0]["text"].endswith("characters left out]")
    assert len(plan["session"][0]["text"]) < TEXT_CHARS + 60
    assert plan["left_out"] == 60 - len(plan["session"]) > 0
    assert len(json.dumps(plan, ensure_ascii=False).encode()) <= ATTEMPT_BYTES
    assert scrub.counts["addresses"] == 1
    assert scrub.counts["paths"] == 60


def test_the_input_and_outputs_of_an_attempt_keep_to_its_bytes_as_its_session_does(tmp_path: Path) -> None:
    write_wave(tmp_path)
    (tmp_path / RUN / "artifacts" / "unit_plan-1.md").write_text("é" * 12_000, encoding="utf-8")
    wave = read_wave(tmp_path, WAVE)
    assert wave is not None
    plan = next(a for run in wave.runs for a in run.attempts if a.run_id == RUN and a.step_id == "plan")
    outputs = {f"out.{n}": "y" * 4_000 for n in range(12)} | {"short": "kept whole"}
    plan = plan.model_copy(update={"outputs": outputs | {"short": "kept whole"}, "error": "z" * 4_000})
    for limit in (60_000, 8_000, 2_000):
        detail = detail_of(tmp_path, plan, Scrubber([]), limit)
        assert len(json.dumps(detail, ensure_ascii=False).encode()) <= limit
        assert detail["input"].endswith("characters left out]") and detail["error"].endswith("characters left out]")
        assert detail["left_out"] + len(detail["session"]) > 0
    detail = detail_of(tmp_path, plan.model_copy(update={"outputs": {"short": "kept whole"}}), Scrubber([]), 8_000)
    assert detail["outputs"] == [{"key": "short", "text": "kept whole"}]  # only the long texts are cut
    assert detail["session"], "the texts leave the session room"


def test_the_texts_of_an_attempt_get_what_the_kept_session_steps_leave(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    write_wave(tmp_path)
    (tmp_path / RUN / "artifacts" / "unit_plan-1.md").write_text("word " * 2_400, encoding="utf-8")
    wave = read_wave(tmp_path, WAVE)
    assert wave is not None
    plan = next(a for run in wave.runs for a in run.attempts if a.run_id == RUN and a.step_id == "plan")

    def step(length: int) -> dict[str, object]:
        return {"kind": "tool", "title": "Bash", "text": "s" * length, "output": "o" * length, "failed": False}

    def detail(steps: list[dict[str, object]], limit: int) -> dict[str, Any]:
        monkeypatch.setattr("dop_yard.details._session", lambda *_: steps)
        made = detail_of(tmp_path, plan, Scrubber([]), limit)
        assert len(json.dumps(made, ensure_ascii=False).encode()) <= limit
        assert made["session"] == steps[: len(made["session"])]
        assert made["left_out"] == len(steps) - len(made["session"])
        return made

    # a step larger than half the bytes finds no room beside the prompt, so the prompt takes its place
    for first, kept in (([], 0), ([step(25)], 1)):
        made = detail(first + [step(4_000)] * 6, 8_571)
        assert len(made["session"]) == kept
        assert len(json.dumps(made, ensure_ascii=False).encode()) > 8_500
    assert detail([step(4_000)] * 6, 15_000)["input"] == "word " * 2_400
    # and beside short texts the session takes what they leave, a large first step included
    plan = plan.model_copy(update={"outputs": {}})
    (tmp_path / RUN / "artifacts" / "unit_plan-1.md").write_text("short", encoding="utf-8")
    assert len(detail([step(2_500), step(2_500)], 8_571)["session"]) == 1


def test_cli_prints_content_only_with_details(tmp_path: Path) -> None:
    write_wave(tmp_path)
    args = [WAVE, "--runs-dir", str(tmp_path), "--export"]
    plain = CliRunner().invoke(app, args)
    assert "details" not in json.loads(plain.stdout)
    full = CliRunner().invoke(app, [*args, "--details", "--hide", "contour"])
    assert full.exit_code == 0
    assert "holds prompts, outputs and sessions of 66 attempts" in full.stderr
    assert "read the rest before you publish it" in full.stderr
    assert "contour" not in full.stdout.lower()
    alone = CliRunner().invoke(app, [WAVE, "--runs-dir", str(tmp_path), "--details"])
    assert alone.exit_code == 2


def test_a_short_name_is_replaced_as_a_word_and_never_dropped() -> None:
    assert Scrubber(["Al", " "])("Al asked al, also ALL and al_x") == "[name] asked [name], also ALL and [name]_x"


def test_texts_inside_a_structured_output_are_replaced() -> None:
    value = {"someone": ["line\n/home/someone/a.py", {"cmd": 'export API_TOKEN="abc defgh"'}], "n": 3}
    public = {"[name]": ["line\n…/a.py", {"cmd": 'export [key]"'}], "n": 3}
    assert Scrubber(["someone"]).value(value) == public


def test_a_hidden_name_leaves_the_park_reason_and_stops_an_export_that_needs_it(tmp_path: Path) -> None:
    write_wave(tmp_path)
    data = recording(tmp_path, WAVE, Scrubber(["tile"]))
    parked = next(lane for lane in data["lanes"] if lane["park"])
    assert parked["park"]["reason"].startswith("Old [name] links")
    with pytest.raises(ValueError, match="'atlas' stands in workflow.name "):
        recording(tmp_path, WAVE, Scrubber(["atlas"]))


def test_a_name_that_starts_like_an_escape_is_replaced() -> None:
    assert Scrubber(["nora"])(r"D\nora wrote \nora") == r"D\[name] wrote \[name]"


def test_an_entry_named_like_a_credential_goes_whole() -> None:
    value = {"password": "a b", "api_key": ["x"], "tokens": 1200, "secret": None, "note": "fine"}
    assert Scrubber([]).value(value) == {
        "password": "[key]",
        "api_key": "[key]",
        "tokens": 1200,
        "secret": None,
        "note": "fine",
    }


def test_long_texts_take_no_time() -> None:
    begin = time.process_time()  # the scrubber's own time, however busy the machine is
    for text in ("a-" * 50_000, "x" * 100_000, "password" * 12_000, "a:" * 50_000, "/home/a" * 14_000, "\\" * 100_000):
        Scrubber(["someone"])(text)
    assert time.process_time() - begin < 5


QUOTES = ('"', "'", '"""', "'''")


@pytest.mark.parametrize("escaped", [0, 1, 2])
@pytest.mark.parametrize("quote", QUOTES)
@pytest.mark.parametrize("name", ["password", "API_TOKEN", "AWS_SECRET_ACCESS_KEY", '"secret"'])
def test_a_credential_goes_in_every_way_to_quote_it(name: str, quote: str, escaped: int) -> None:
    """Plain, and as JSON inside a text holds it once or twice; also behind an empty credential."""
    values = ["hunter2222", "1234567890", "blue horse, red moon", "horse\\battery", "a#b;c/d=e+f"]
    values += ["it's blue horse"] if quote != "'" else []
    values += ["blue\nhorse", "\nblue horse"] if len(quote) == 3 else []
    for value in values:
        for before in ("", f"password={quote}{quote};", f"x = 1; secret: {quote}{quote}\n"):
            for sign in ("=", ": ", " = "):
                text = f"{before}{name}{sign}{quote}{value}{quote} and the rest"
                for _ in range(escaped):
                    text = json.dumps(text)[1:-1]
                clean = Scrubber([])(text)
                left = [
                    word for word in ("hunter", "12345", "blue", "horse", "moon", "battery", "c/d") if word in clean
                ]
                assert not left, (text, clean)
                assert clean.endswith(" and the rest"), (text, clean)


def test_a_credential_of_any_text_goes_however_deep_it_is_quoted() -> None:
    """Random values with quotes, backslashes and line breaks, written as Python and JSON write them."""
    pick = random.Random(7)
    parts = ["hunter", "horse", " ", ",", ";", '"', "'", "\\", "\n", "}", "=", '""', "\\\\"]
    for _ in range(4000):
        value = "horse" + "".join(pick.choices(parts, k=pick.randint(0, 6)))
        written = pick.choice([json.dumps, repr])(value)
        first = pick.choice(["", 'token="";', "secret='' ", 'password="C:\\\\";'])
        text = f"{first}{pick.choice(['password=', 'api_key: '])}{written} and the rest"
        for _ in range(pick.randint(0, 3)):
            text = json.dumps(text)[1:-1]
        clean = Scrubber([])(text)
        assert "hunter" not in clean and "horse" not in clean, (text, clean)
        assert clean.endswith(" and the rest"), (text, clean)


@pytest.mark.parametrize(
    "text",
    [
        'password=""hunter2222"" next',
        "password=''hunter2222'' next",
        r"password=\"\"hunter2222\"\" next",
        r"{\"password\": \"ab\\\"hunter2222\"}",
        r'password="C:\"; token="hunter2222"',
        """PASSWORD='"'"'hunter2222'"'"' next""",
        r"PASSWORD='\''hunter2222'\'' next",
        r"PASSWORD='it'\''s hunter2222' next",
        """PASSWORD=ab'c'"hunter2222" next""",
        'password="""""""hunter2222""""""" next',
        'password=""""""hunter2222 next',
        """PASSWORD=''"'"'hunter2222' next""",
        "0123456789abcdef0123456789abcdef_password=hunter2222",
        "sk-abcdefgh_token: hunter2222",
        "Authorization: Bearer secret='my hunter2222'",
    ],
)
def test_odd_quotes_hide_no_credential(text: str) -> None:
    assert "hunter" not in Scrubber([])(text)


@pytest.mark.parametrize(
    "text",
    [
        'os.environ["DB_PASSWORD"] = "hunter2222"',
        'process.env["API_TOKEN"]="hunter2222"',
        "config['secret'] = 'hunter2222'",
        r"os.environ[\"DB_PASSWORD\"] = \"hunter2222\"",
        'password: str = "hunter2222"',
        'api_key: Optional[str] = "hunter2222"',
        "const token: string | undefined = 'hunter2222';",
        'const API_KEY: &str = "hunter2222";',
        'password := "hunter2222"',
        "'password' => 'hunter2222',",
        "DB_PASS=hunter2222",
        "PGPASS=hunter2222 psql",
        "smtp_pass: hunter2222",
        "password: |\n  hunter2222\n",
        "  secret: >-\n    first\n\n    hunter2222\n  user: bob",
        "- token: |2\n      hunter2222",
        r'{"text": "password: |\n  hunter2222\n"}',
        "password: |\r\n  hunter2222\r\n",
    ],
)
def test_every_form_of_assignment_is_masked(text: str) -> None:
    clean = Scrubber([])(text)
    assert "hunter" not in clean, clean


def test_a_block_ends_where_its_indent_does() -> None:
    text = "- password: |\n    hunter2222\n  user: bob\nnext: 1"
    assert Scrubber([])(text) == "- [key]\n  user: bob\nnext: 1"


@pytest.mark.parametrize(
    "key",
    [
        "-----BEGIN PGP PRIVATE KEY BLOCK-----\n\nlQOYBF\n-----END PGP PRIVATE KEY BLOCK-----",
        "hf_" + "abcdefghij" * 3,
        "npm_" + "abcdefghij" * 3,
        "whsec_" + "abcdefghij" * 3,
        "ghr_" + "abcdefghij" * 3,
        "ASIA" + "ABCDEFGH" * 2,
        "dop_v1_" + "abcdef" * 6,
        "SG." + "a" * 22 + "." + "b" * 43,
        "AGE-SECRET-KEY-1" + "QPZRY" * 6,
        "ya29." + "abcdefghij" * 3,
        "1//0g" + "abcdefghij" * 3,
        "GOCSPX-" + "abcdefghij" * 3,
        "shpat_" + "abcdefghij" * 3,
        "glrt-" + "abcdefghij" * 2,
        "xapp-1-" + "abcdefghij" * 2,
        "lin_api_" + "abcdefghij" * 3,
        "sntryu_" + "abcdef" * 6,
        "pypi-AgEI" + "abcdefghij" * 3,
    ],
)
def test_every_key_format_is_masked_and_withholds_a_reason(key: str) -> None:
    assert Scrubber([])(f"got {key} here") == "got [key] here"
    assert public_reason(f"got {key} here") is None


@pytest.mark.parametrize(
    ("text", "public"),
    [
        ("/mnt/c/Users/Jane", "~"),
        ("cd /mnt/d/users/Jane && ls", "cd ~ && ls"),
        ("/mnt/c/Users/Jane Doe", "~"),
        ("/mnt/c/Users/Jane Doe/Documents/x.txt", "…/x.txt"),
        (r"C:\Users\Jane Doe\x.txt", "[path]"),
        (r"open \\server\share\Jane\x.txt now", "open [path] now"),
        (r"\\wsl.localhost\Ubuntu\home\jane", "[path]"),
        (r"\\\\server\\Users\\Jane Doe\\x", "[path]"),
        ("/media/jane", "~"),
        ("/media/jane/My Disk/x.txt", "…/My Disk/x.txt"),
        ("/run/media/jane/disk/x.txt", "…/x.txt"),
        ("/Volumes/Jane Doe", "~"),
        ("/Volumes/Jane Doe/x.txt", "…/x.txt"),
        ("see ~jane", "see ~"),
        ("~jane/x.txt", "…/x.txt"),
        ("src/media/a.png and HEAD~main", "src/media/a.png and HEAD~main"),
    ],
)
def test_every_path_form_is_masked(text: str, public: str) -> None:
    clean = Scrubber([])(text)
    assert "jane" not in clean.lower() and "Doe" not in clean, clean
    if "My Disk" not in text:
        assert clean == public


@pytest.mark.parametrize("space", ["\r", "\x0b", "\x0c", "\x85", "\u2028", "\xa0"])
def test_non_printable_whitespace_becomes_a_space_before_the_rules_apply(space: str) -> None:
    assert Scrubber([])(f"foo{space}sk-abcdefgh1234") == "foo [key]"


@pytest.mark.parametrize("details", [False, True])
@pytest.mark.parametrize(
    "reason",
    [
        "Login fails with DB_PASSWORD=hunter2222, which one is right?",
        "Is dbPassword hunter2222?",
        "Use PGPASS=hunter2222?",
        "Set db_pass to what?",
        "Is pass: |\n  hunter2222 right?",
        "Is pass: |\r\n  hunter2222 right?",
        "PGPASS: |\r\n  hunter2222\r\n",
        "PGPASS: |\r  hunter2222",
        "PGPASS: |\xa0\n  hunter2222",
        "PGPASS: |\u2028  hunter2222",
        "Is hf_" + "abcdefghij" * 3 + " right?",
    ],
)
def test_a_park_reason_with_a_credential_is_withheld(tmp_path: Path, reason: str, details: bool) -> None:
    write_wave(tmp_path)
    for journal in tmp_path.glob("*/events.jsonl"):
        lines = [json.loads(line) for line in journal.read_text(encoding="utf-8").splitlines()]
        for event in lines:
            for holder in (event, event.get("outputs") or {}):
                park = holder.get("park") or holder.get("task.park")
                if isinstance(park, dict):
                    park["reason"] = reason
        journal.write_text("".join(json.dumps(line) + "\n" for line in lines), encoding="utf-8")
    data = recording(tmp_path, WAVE, Scrubber([]) if details else None)
    parks = [lane["park"] for lane in data["lanes"] if lane["park"] and lane["park"]["kind"] != "waiting"]
    assert parks and all(park["reason"] is None for park in parks)


def test_a_reason_about_a_check_that_should_pass_goes_out() -> None:
    assert public_reason("Should the gate pass without it, or bypass it?") is not None


def test_a_name_that_starts_like_a_key_prefix_stays() -> None:
    assert Scrubber([])("npm_install_step and hf_download_model") == "npm_install_step and hf_download_model"


@pytest.mark.parametrize(
    "token",
    [
        "sntrys_eyJpYXQiOjE3MDAwMDAwMDAsInVybCI6Imh0dHBzOi8vc2VudHJ5LmlvIn0=_abcdefgh1234567890",
        "sntrys_abc+def/ghijklmnopqrstuvwx_abc+def/ghij1234567890",
    ],
)
def test_a_sentry_organization_token_goes_whole(token: str) -> None:
    assert Scrubber([])(f"got {token} here") == "got [key] here"
    assert public_reason(f"got {token} here") is None


@pytest.mark.parametrize(
    "text",
    [
        '{\n  "yaml": "password: |\\n  hunter2222\\n"\n}',
        '    s = "password: |\\n  hunter2222\\n"',
        '    s = "  - password: |\\n      hunter2222\\n"',
        '{\n  "yaml": "password: |\\r\\n  hunter2222\\r\\n"\n}',
        '{\n  "yaml": "password: |\\\\n  hunter2222\\\\n"\n}',
        "password: |\\n\\thunter2222\\n",
    ],
)
def test_a_block_scalar_in_an_indented_string_is_masked(text: str) -> None:
    clean = Scrubber([])(text)
    assert "hunter" not in clean, clean


@pytest.mark.parametrize("escape", ["\\n", "\\t", "\\r", "\\\\n"])
@pytest.mark.parametrize(
    "path",
    [r"\\server\share\Jane\x.txt", r"\\nas\share\Jane\x.txt", r"C:\Users\Jane\a.txt", r"\\\\nas\\Jane\\x"],
)
def test_a_windows_path_behind_an_escaped_break_is_masked(escape: str, path: str) -> None:
    assert Scrubber([])(f"error{escape}{path} end") == f"error{escape}[path] end"


def _named_wave(runs: Path, old: str = "", new: str = "") -> None:
    """The simulated wave with `lanes` renamed, so that no name of it holds `lane`; also with `old`
    replaced by `new` in its journals and workflow."""
    write_wave(runs)
    for file in [*runs.glob("*/events.jsonl"), *runs.glob("*/artifacts/workflow.yaml")]:
        text = file.read_text(encoding="utf-8").replace("lanes", "queues")
        file.write_text(text.replace(old, new) if old else text, encoding="utf-8")


def _export_as(user: str, runs: Path, monkeypatch: pytest.MonkeyPatch) -> Result:
    monkeypatch.setenv("HOME", f"/home/{user}")
    return CliRunner().invoke(app, [WAVE, "--runs-dir", str(runs), "--export", "--details"])


@pytest.mark.parametrize("user", ["max", "runner", "node", "step", "lane", "claude"])
def test_a_user_named_like_a_word_of_the_recording_exports(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, user: str
) -> None:
    _named_wave(tmp_path)
    done = _export_as(user, tmp_path, monkeypatch)
    assert done.exit_code == 0, done.output
    data = json.loads(done.stdout)
    assert any(attempt["runner"] and attempt["runner"].startswith("claude") for attempt in data["attempts"])
    reasons = [lane["park"]["reason"] for lane in data["lanes"] if lane["park"]]
    contents = [
        text
        for detail in data["details"]
        for text in (
            detail["input"],
            detail["error"],
            *(output["text"] for output in detail["outputs"]),
            *(step[key] for step in detail["session"] for key in ("title", "text", "output")),
        )
        if text
    ]
    assert not [text for text in (*reasons, *contents) if Scrubber([], user=user).named(text.replace("[name]", ""))]


@pytest.mark.parametrize(
    ("old", "new", "field"),
    [
        ("ATLAS-11", "zelda-11", r"lanes\[0\]\.tasks\[0\]|lanes\[0\]\.label"),
        ("plan-review", "zelda-review", r"workflow\.flows\[\d\]\.steps\[\d\]\.step_id"),
        ("repair", "zelda", r"workflow\.flows\[\d\]\.(name|steps\[\d\]\.on_fail\.target)"),
        ("atlas-build", "zelda-build", r"workflow\.name"),
        ('"decision"', '"zelda"', r"lanes\[\d\]\.park\.kind"),
    ],
    ids=["task", "step", "flow", "workflow", "park kind"],
)
def test_the_users_name_in_a_name_from_outside_stops_the_export_and_names_the_field(
    tmp_path: Path, old: str, new: str, field: str
) -> None:
    _named_wave(tmp_path, old, new)
    with pytest.raises(ValueError, match=rf"'zelda' stands in ({field}) "):
        recording(tmp_path, WAVE, Scrubber([], user="zelda"))


def test_a_name_given_to_hide_is_searched_in_the_whole_recording(tmp_path: Path) -> None:
    _named_wave(tmp_path)
    for scrub in (Scrubber(["claude"]), Scrubber(["claude"], user="claude")):
        with pytest.raises(ValueError, match="'claude' stands in"):
            recording(tmp_path, WAVE, scrub)


NAMES = ["Northwind Distributors", "Buyer Northwind", "M\u00fcller"]


@pytest.mark.parametrize(
    "spelled",
    [
        "Northwind\nDistributors",
        "Northwind  Distributors",
        "Northwind\r\n\tDistributors",
        "Northwind\u00a0Distributors",
        r"Northwind\nDistributors",
        "Mu\u0308ller",
        "M\u00dcLLER",
    ],
)
def test_a_hidden_name_is_found_across_white_space_and_unicode_forms(spelled: str) -> None:
    assert Scrubber(NAMES)(f"ask {spelled} today") == "ask [name] today"
    if "\\" not in spelled:  # an escape stands for white space in content alone
        assert Scrubber(NAMES).named(f"ask {spelled}") is not None


@pytest.mark.parametrize(
    ("hidden", "said"), [("Strau\u00df", "STRAUSS"), ("STRAUSS", "Strau\u00df"), ("Wei\u00df", "WEI\u1e9e")]
)
def test_a_hidden_name_with_a_sharp_s_is_found_in_capitals(hidden: str, said: str) -> None:
    assert Scrubber([hidden])(f"ask {said} today") == "ask [name] today"
    assert public_reason(f"ask {said} today", Scrubber([hidden])) == "ask [name] today"


@pytest.mark.parametrize("given", ["Northwind  Distributors", " Northwind\tDistributors ", "Mu\u0308ller"])
def test_a_name_given_in_another_spelling_is_hidden(given: str) -> None:
    assert Scrubber([given]).names("Northwind Distributors, M\u00fcller") != "Northwind Distributors, M\u00fcller"
    assert public_reason(f"ask {given} today", Scrubber([given])) == "ask [name] today"


def test_a_decomposed_name_is_hidden_in_a_park_reason_and_the_rest_keeps_its_form() -> None:
    before = "Fra\u0308gt "
    assert public_reason(before + "Mu\u0308ller today?", Scrubber(NAMES)) == before + "[name] today?"
    assert public_reason(before + "Mu\u0308ller", Scrubber(["Mu\u0308ller"])) == before + "[name]"


@pytest.mark.parametrize(
    ("text", "public"),
    [
        ("ask Buyer Northwind Distributors now", "ask [name] now"),
        ("anna anna anna", "[name]"),
        ("Buyer Northwind, Northwind Distributors", "[name], [name]"),
    ],
)
def test_overlapping_names_are_replaced_as_one(text: str, public: str) -> None:
    assert Scrubber([*NAMES, "anna anna"])(text) == public


@pytest.mark.parametrize("cut", range(1, len("Northwind Distributors")))
def test_the_rest_of_a_name_that_dopflow_cut_is_hidden(cut: int) -> None:
    error = "Northwind Distributors failed " + "x" * 3_000
    text = truncate_tail(error, len(error) - cut)
    for shown in (text, json.dumps({"failure": text})):
        clean = Scrubber(NAMES)(shown)
        assert re.search(r"\.\.\.\](\n|\\n) ?\[name\] failed", clean)
