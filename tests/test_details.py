"""The content export: what of prompts, outputs and sessions a public demo gets, and what is taken out."""

from __future__ import annotations

import json
import random
import time
from pathlib import Path

import pytest
from simulated_wave import WAVE, write_wave
from typer.testing import CliRunner

from dop_yard.cli import app
from dop_yard.details import ATTEMPT_BYTES, TEXT_CHARS, Scrubber
from dop_yard.recording import recording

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
    with pytest.raises(ValueError, match="'atlas' stands in a task id"):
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
    begin = time.monotonic()
    for text in ("a-" * 50_000, "x" * 100_000, "password" * 12_000, "a:" * 50_000, "/home/a" * 14_000, "\\" * 100_000):
        Scrubber(["someone"])(text)
    assert time.monotonic() - begin < 5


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
