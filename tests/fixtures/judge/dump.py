# Prints golden.ts: the frozen judge contract as dstack-reflector's Python
# surface computes it, the oracle tests/judge.test.ts checks hooks/core/judge.lib.ts
# against. README.md names the command.
#
# A modified port of dstack-reflector's cross-surface test (Apache License 2.0,
# Copyright 2025 cognitive-glitch; omp/codex-reflector.test.ts, commit ec7e529).
# Changed: the cases add exact probability ties, a newline at exactly half a
# part, and texts built from repeated units; parts are recorded by their
# UTF-8 bytes; the output is a TypeScript module.
import importlib.util
import json
import sys

spec = importlib.util.spec_from_file_location("reflector", sys.argv[1])
assert spec is not None
surface = importlib.util.module_from_spec(spec)
assert spec.loader is not None
spec.loader.exec_module(surface)

# The pack words these dimensions' criteria its own way (hooks/core/judge.lib.ts
# DIMENSIONS); the surface's verdicts, parts and scorecards are checked with them.
PACK_CRITERIA = {
    "correctness": [
        "It contains a defect that produces a wrong result, a crash, data loss, or a security hole on a realistic input, or it hides a failure behind a swallowed error or a silent fallback.",
        "It works on the main path but mishandles a specific edge case, error path, or boundary value.",
        "No incorrect behavior is visible in it.",
    ],
    "spec_completion": [
        "A required part is missing, stubbed, left as a placeholder, or claimed done without being done, so it does not do its stated job.",
        "The main job is done but a named sub-part, caller, test, or document is left unfinished.",
        "Nothing it starts is left unfinished.",
    ],
    "complexity": [
        "It adds structure that is hard to follow or that nothing needs: deep nesting, a long function with many branches, an abstraction layer with a single use, or an unused option, fallback, or compatibility layer.",
        "It is more involved than the task needs in one specific place, such as an extra parameter, flag, or indirection.",
        "It is as simple as the task allows.",
    ],
    "slop": [
        "It contains filler that must not ship: dead or commented-out code, duplicated blocks, generic names such as helper or data, comments that restate the code or narrate the change, or prose that pads or hedges.",
        "It contains one or two small leftovers, such as an unused import, a stale comment, a vague name, or a filler sentence.",
        "It contains no filler, leftovers, hedging, or vague names.",
    ],
    "design": [
        "It puts a responsibility in the wrong place, breaks an existing interface contract, couples parts that change for different reasons, or patches around a broken structure instead of fixing it.",
        "It works within the structure but leaks an internal detail, duplicates an existing mechanism, or names something misleadingly.",
        "It fits the surrounding structure and its interfaces are clear.",
    ],
}
for dimension in surface._DIMENSIONS:
    if dimension["id"] in PACK_CRITERIA:
        dimension["criteria"] = PACK_CRITERIA[dimension["id"]]

EMOJI = chr(0x1F600)
HIGH = chr(0xD800)
LOW = chr(0xDC00)
CLEAN = {"0": 0.05, "1": 0.05, "2": 0.9}
DIMENSION_IDS = [d["id"] for d in surface._DIMENSIONS]


def score(p0, p1, p2):
    return {"type": "score", "probabilities": {"0": p0, "1": p1, "2": p2}}


def noul(value):
    return {"type": "noul", "noul": value}


def dimensions(**overrides):
    answers = {i: {"type": "score", "probabilities": dict(CLEAN)} for i in DIMENSION_IDS}
    answers.update(overrides)
    return answers


def write(**overrides):
    return {
        "is_executable_code": noul(0.9),
        "touches_shared_state": noul(0.9),
        "has_placeholder": noul(0),
        **dimensions(**overrides),
    }


def judged(answers, model="jev-1.14.0"):
    return {"answers": answers, "model": model}


UI_CLEAN = {k: score(0.05, 0.05, 0.9) for k in ("layout", "animation", "accessibility")}

# Each case's text is its segments joined, each unit repeated its count.
CHUNKS = [
    ([["line one\nline two\nline three", 1]], 16),
    ([["한국어 텍스트입니다. ", 200]], 64),
    ([["emoji " + EMOJI + " test text", 1]], 10),
    ([["lone " + HIGH + " surrogate in text", 1]], 8),
    ([["ab" + EMOJI + "cd", 1]], 4),
    ([["low " + LOW + " here", 1]], 5),
    ([["\n", 10]], 4),
    ([["alpha\r\nbeta\r\ngamma\r\ndelta\r\n", 1]], 12),
    ([["한", 13], ["\n", 1], ["x", 60]], 64),
    ([["a", 9000], ["\n", 1], ["b", 10000], ["\n", 1], ["c", 20000]], None),
    ([["한국어 줄 " + EMOJI + " with text\n", 2500]], None),
    ([[EMOJI, 20000]], None),
    ([["x", 27999], ["\n", 1], ["y", 5]], None),
    ([["x", 13999], ["\n", 1], ["y", 20000]], None),
    ([["x", 14000], ["\n", 1], ["y", 20000]], None),
    ([["", 1]], None),
]

QUESTIONS = {
    "write": ["write", "src/a.py"],
    "writeUi": ["write", "src/Page.TSX"],
    "writeDotfile": ["write", "site/.html"],
    "writeDottedDirectory": ["write", "pkg.css/Makefile"],
    "writeNested": ["write", "web/archive.tar.css"],
    "plan": ["plan", ""],
    "stop": ["stop", ""],
}

COMBINED = [
    ["FAIL", None],
    ["PASS", None],
    ["PASS", "PASS"],
    ["PASS", "UNCERTAIN"],
    ["PASS"],
    [None],
    ["FAIL", "UNCERTAIN", None],
]

JUDGED = [
    ["write", write()],
    ["write", write(correctness=score(0.7, 0.2, 0.1))],
    ["write", write(correctness=score(0.6999, 0.2, 0.1001))],
    ["write", write(has_placeholder=noul(0.9))],
    ["write", write(has_placeholder=noul(0.4))],
    ["write", write(is_executable_code=noul(0.2), performance=score(0.95, 0.03, 0.02))],
    ["write", write(touches_shared_state=noul(0.2), concurrency=score(0.95, 0.03, 0.02))],
    ["write", write(slop=score(0.05, 0.93, 0.02))],
    ["write", write(**{**UI_CLEAN, "layout": score(0.84, 0.1, 0.06)})],
    ["plan", dimensions(design=score(0.35, 0.05, 0.6))],
    ["plan", dimensions(design=score(0.05, 0.475, 0.475))],
    ["stop", dimensions(correctness=score(0.9, 0.05, 0.05))],
    ["stop", dimensions(correctness=score(0.8999, 0.05, 0.0501))],
    # Exact ties at two decimals (odd multiples of 1/8): Python rounds them to even.
    ["write", write(correctness=score(0.625, 0.25, 0.125))],
    ["plan", dimensions(design=score(0.125, 0.5, 0.375))],
    ["plan", dimensions(design=score(0.125, 0.0, 0.875))],
    ["stop", dimensions(correctness=score(0.875, 0.0625, 0.0625))],
    ["stop", dimensions(complexity=score(0.375, 0.5, 0.125))],
]

SCORECARDS = [
    ["plan", [judged(dimensions(design=score(0.35, 0.05, 0.6)))], True],
    ["write", [judged(write(correctness=score(0.8, 0.1, 0.1))), judged(write())], False],
    [
        "stop",
        [judged(dimensions(correctness=score(0.9, 0.05, 0.05)), "m1"), {"cause": "judge request failed: HTTP 400"}],
        False,
    ],
    ["plan", [judged(dimensions())], False],
    ["write", [judged(write(), "m1"), judged(write(), "m2")], False],
    [
        "write",
        [
            judged(write(design=score(0.625, 0.2, 0.175))),
            judged(write(design=score(0.5, 0.25, 0.25)), "m2"),
            {"cause": "judge request timed out"},
        ],
        False,
    ],
]


def text_of(segments):
    return "".join(unit * count for unit, count in segments)


# A review's state, each field built from segments; the states it splits into show the subject by its UTF-8 bytes.
STATE_CASES = [
    ["write", [["file", [["src/a.ts", 1]]], ["subject", [["x = 1\n", 1]]], ["request", [["Set x", 1]]]]],
    ["write", [["file", [["src/b.ts", 1]]], ["subject", [["a", 20000]]], ["request", [["b", 9000]]]]],
    ["write", [["file", [["src/c.ts", 1]]], ["subject", [["y" * 15000 + "\n", 3]]], ["request", [["Fix it", 1]]]]],
    ["write", [["file", [["src/d.ts", 1]]], ["subject", [["z", 100]]]]],
    ["stop", [["subject", [["s", 28000]]]]],
    ["stop", [["subject", [["s", 28001]]]]],
    ["plan", [["subject", [["한", 9334]]]]],
]


def review_states(spec):
    states, judged = surface._chunk_states({key: text_of(segments) for key, segments in spec})
    shown = [
        {key: len(value.encode("utf-8", "surrogatepass")) if key == "subject" else value for key, value in state.items()}
        for state in states
    ]
    return shown, judged


def chunk_bytes(segments, limit):
    text = text_of(segments)
    chunks = surface._chunk_text(text) if limit is None else surface._chunk_text(text, limit)
    return [len(chunk.encode("utf-8", "surrogatepass")) for chunk in chunks]


golden = {
    "thresholds": [surface.FAIL_AT_ADVISORY, surface.PASS_BELOW, surface.BLOCK_AT, surface.CHUNK_MAX_BYTES],
    "questions": [[name, route, path, surface.build_questions(route, path)] for name, (route, path) in QUESTIONS.items()],
    "questionsNoCompleteness": [
        [name, route, path, surface.build_questions(route, path, False)] for name, (route, path) in QUESTIONS.items()
    ],
    "chunks": [[segments, limit, chunk_bytes(segments, limit)] for segments, limit in CHUNKS],
    "combined": [[verdicts, surface.combine_verdicts(verdicts)] for verdicts in COMBINED],
    "judged": [
        [route, answers, surface.derive_verdict(route, answers), surface.render_scorecard(route, [judged(answers)], True)]
        for route, answers in JUDGED
    ],
    "states": [[route, spec, *review_states(spec)] for route, spec in STATE_CASES],
    "scorecards": [
        [route, results, complete, surface.render_scorecard(route, results, complete)]
        for route, results, complete in SCORECARDS
    ],
}

sys.stdout.write(
    "// Written by dump.py from dstack-reflector's Python surface, with the pack's criteria; README.md names the command.\n"
    "// dstack-reflector is Copyright 2025 cognitive-glitch, under the Apache License 2.0 (Apache-2.0);\n"
    "// this repository's NOTICE file credits it.\n"
    "// The test kit loads only code files, so the JSON it printed sits in this module.\n"
    "export const GOLDEN: unknown = " + json.dumps(golden, indent=1) + "\n"
)
