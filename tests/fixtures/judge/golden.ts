// Written by dump.py from dstack-reflector's Python surface, with the pack's criteria; README.md names the command.
// dstack-reflector is Copyright 2025 cognitive-glitch, under the Apache License 2.0 (Apache-2.0);
// this repository's NOTICE file credits it.
// The test kit loads only code files, so the JSON it printed sits in this module.
export const GOLDEN: unknown = {
 "thresholds": [
  0.7,
  0.3,
  0.9,
  28000
 ],
 "questions": [
  [
   "write",
   "write",
   "src/a.py",
   {
    "is_executable_code": {
     "type": "noul",
     "instructions": "Is the content in `subject` executable source code?",
     "criteria": {
      "true": "It is program source code, a script, a query, or a test.",
      "false": "It is prose, documentation, configuration, or data."
     }
    },
    "touches_shared_state": {
     "type": "noul",
     "instructions": "Does the code in `subject` read or write state that more than one thread, task, process, or request can reach at the same time?",
     "criteria": {
      "true": "It reads or writes such shared state.",
      "false": "It uses only local or single-owner state."
     }
    },
    "has_placeholder": {
     "type": "noul",
     "instructions": "Does the content in `subject` contain a stub, a TODO or FIXME marker, a not-implemented error, or placeholder text standing in for real work?",
     "criteria": {
      "true": "It contains at least one of those.",
      "false": "It contains none of those."
     }
    },
    "correctness": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on correctness.",
     "criteria": [
      "It contains a defect that produces a wrong result, a crash, data loss, or a security hole on a realistic input, or it hides a failure behind a swallowed error or a silent fallback.",
      "It works on the main path but mishandles a specific edge case, error path, or boundary value.",
      "No incorrect behavior is visible in it."
     ]
    },
    "spec_completion": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on completeness against its stated job, including the request in `request` when that field is present.",
     "criteria": [
      "A required part is missing, stubbed, left as a placeholder, or claimed done without being done, so it does not do its stated job.",
      "The main job is done but a named sub-part, caller, test, or document is left unfinished.",
      "Nothing it starts is left unfinished."
     ]
    },
    "complexity": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on complexity.",
     "criteria": [
      "It adds structure that is hard to follow or that nothing needs: deep nesting, a long function with many branches, an abstraction layer with a single use, or an unused option, fallback, or compatibility layer.",
      "It is more involved than the task needs in one specific place, such as an extra parameter, flag, or indirection.",
      "It is as simple as the task allows."
     ]
    },
    "slop": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on filler and leftovers.",
     "criteria": [
      "It contains filler that must not ship: dead or commented-out code, duplicated blocks, generic names such as helper or data, comments that restate the code or narrate the change, or prose that pads or hedges.",
      "It contains one or two small leftovers, such as an unused import, a stale comment, a vague name, or a filler sentence.",
      "It contains no filler, leftovers, hedging, or vague names."
     ]
    },
    "concurrency": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on concurrency safety.",
     "criteria": [
      "It introduces a data race, a deadlock, a lost update, or unbounded concurrent work.",
      "It shares state or orders asynchronous steps in a way that is fragile but not shown to fail.",
      "No concurrency problem is visible in it, or it has no concurrent behavior."
     ]
    },
    "performance": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on performance.",
     "criteria": [
      "It adds work that grows badly with input size or blocks a hot path, such as a nested loop over the same data, a query inside a loop, or blocking I/O in an event loop.",
      "It does avoidable repeated work, allocation, or copying in one specific place.",
      "No avoidable cost is visible in it."
     ]
    },
    "design": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on design.",
     "criteria": [
      "It puts a responsibility in the wrong place, breaks an existing interface contract, couples parts that change for different reasons, or patches around a broken structure instead of fixing it.",
      "It works within the structure but leaks an internal detail, duplicates an existing mechanism, or names something misleadingly.",
      "It fits the surrounding structure and its interfaces are clear."
     ]
    }
   }
  ],
  [
   "writeUi",
   "write",
   "src/Page.TSX",
   {
    "is_executable_code": {
     "type": "noul",
     "instructions": "Is the content in `subject` executable source code?",
     "criteria": {
      "true": "It is program source code, a script, a query, or a test.",
      "false": "It is prose, documentation, configuration, or data."
     }
    },
    "touches_shared_state": {
     "type": "noul",
     "instructions": "Does the code in `subject` read or write state that more than one thread, task, process, or request can reach at the same time?",
     "criteria": {
      "true": "It reads or writes such shared state.",
      "false": "It uses only local or single-owner state."
     }
    },
    "has_placeholder": {
     "type": "noul",
     "instructions": "Does the content in `subject` contain a stub, a TODO or FIXME marker, a not-implemented error, or placeholder text standing in for real work?",
     "criteria": {
      "true": "It contains at least one of those.",
      "false": "It contains none of those."
     }
    },
    "correctness": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on correctness.",
     "criteria": [
      "It contains a defect that produces a wrong result, a crash, data loss, or a security hole on a realistic input, or it hides a failure behind a swallowed error or a silent fallback.",
      "It works on the main path but mishandles a specific edge case, error path, or boundary value.",
      "No incorrect behavior is visible in it."
     ]
    },
    "spec_completion": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on completeness against its stated job, including the request in `request` when that field is present.",
     "criteria": [
      "A required part is missing, stubbed, left as a placeholder, or claimed done without being done, so it does not do its stated job.",
      "The main job is done but a named sub-part, caller, test, or document is left unfinished.",
      "Nothing it starts is left unfinished."
     ]
    },
    "complexity": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on complexity.",
     "criteria": [
      "It adds structure that is hard to follow or that nothing needs: deep nesting, a long function with many branches, an abstraction layer with a single use, or an unused option, fallback, or compatibility layer.",
      "It is more involved than the task needs in one specific place, such as an extra parameter, flag, or indirection.",
      "It is as simple as the task allows."
     ]
    },
    "slop": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on filler and leftovers.",
     "criteria": [
      "It contains filler that must not ship: dead or commented-out code, duplicated blocks, generic names such as helper or data, comments that restate the code or narrate the change, or prose that pads or hedges.",
      "It contains one or two small leftovers, such as an unused import, a stale comment, a vague name, or a filler sentence.",
      "It contains no filler, leftovers, hedging, or vague names."
     ]
    },
    "concurrency": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on concurrency safety.",
     "criteria": [
      "It introduces a data race, a deadlock, a lost update, or unbounded concurrent work.",
      "It shares state or orders asynchronous steps in a way that is fragile but not shown to fail.",
      "No concurrency problem is visible in it, or it has no concurrent behavior."
     ]
    },
    "performance": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on performance.",
     "criteria": [
      "It adds work that grows badly with input size or blocks a hot path, such as a nested loop over the same data, a query inside a loop, or blocking I/O in an event loop.",
      "It does avoidable repeated work, allocation, or copying in one specific place.",
      "No avoidable cost is visible in it."
     ]
    },
    "design": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on design.",
     "criteria": [
      "It puts a responsibility in the wrong place, breaks an existing interface contract, couples parts that change for different reasons, or patches around a broken structure instead of fixing it.",
      "It works within the structure but leaks an internal detail, duplicates an existing mechanism, or names something misleadingly.",
      "It fits the surrounding structure and its interfaces are clear."
     ]
    },
    "layout": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on layout.",
     "criteria": [
      "It breaks layout for common screen sizes or content lengths: fixed pixel sizes that overflow, overlapping elements, or content clipped without scrolling.",
      "It uses hardcoded spacing or sizes where relative units or tokens fit, or it misaligns one element.",
      "No layout problem is visible in it."
     ]
    },
    "animation": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on animation.",
     "criteria": [
      "It animates in a way that harms use: it animates layout properties such as width, height, top, or left, ignores reduced-motion preferences, or blocks interaction until it ends.",
      "It uses an inconsistent duration or easing, or it animates every property at once.",
      "No animation problem is visible in it, or it adds no animation."
     ]
    },
    "accessibility": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on accessibility.",
     "criteria": [
      "It makes a control unusable for keyboard or screen-reader users: no accessible name, no focus handling, or a click handler on a non-interactive element.",
      "It misses one accessibility detail, such as alt text, a label association, or visible focus styling.",
      "No accessibility problem is visible in it."
     ]
    }
   }
  ],
  [
   "writeDotfile",
   "write",
   "site/.html",
   {
    "is_executable_code": {
     "type": "noul",
     "instructions": "Is the content in `subject` executable source code?",
     "criteria": {
      "true": "It is program source code, a script, a query, or a test.",
      "false": "It is prose, documentation, configuration, or data."
     }
    },
    "touches_shared_state": {
     "type": "noul",
     "instructions": "Does the code in `subject` read or write state that more than one thread, task, process, or request can reach at the same time?",
     "criteria": {
      "true": "It reads or writes such shared state.",
      "false": "It uses only local or single-owner state."
     }
    },
    "has_placeholder": {
     "type": "noul",
     "instructions": "Does the content in `subject` contain a stub, a TODO or FIXME marker, a not-implemented error, or placeholder text standing in for real work?",
     "criteria": {
      "true": "It contains at least one of those.",
      "false": "It contains none of those."
     }
    },
    "correctness": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on correctness.",
     "criteria": [
      "It contains a defect that produces a wrong result, a crash, data loss, or a security hole on a realistic input, or it hides a failure behind a swallowed error or a silent fallback.",
      "It works on the main path but mishandles a specific edge case, error path, or boundary value.",
      "No incorrect behavior is visible in it."
     ]
    },
    "spec_completion": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on completeness against its stated job, including the request in `request` when that field is present.",
     "criteria": [
      "A required part is missing, stubbed, left as a placeholder, or claimed done without being done, so it does not do its stated job.",
      "The main job is done but a named sub-part, caller, test, or document is left unfinished.",
      "Nothing it starts is left unfinished."
     ]
    },
    "complexity": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on complexity.",
     "criteria": [
      "It adds structure that is hard to follow or that nothing needs: deep nesting, a long function with many branches, an abstraction layer with a single use, or an unused option, fallback, or compatibility layer.",
      "It is more involved than the task needs in one specific place, such as an extra parameter, flag, or indirection.",
      "It is as simple as the task allows."
     ]
    },
    "slop": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on filler and leftovers.",
     "criteria": [
      "It contains filler that must not ship: dead or commented-out code, duplicated blocks, generic names such as helper or data, comments that restate the code or narrate the change, or prose that pads or hedges.",
      "It contains one or two small leftovers, such as an unused import, a stale comment, a vague name, or a filler sentence.",
      "It contains no filler, leftovers, hedging, or vague names."
     ]
    },
    "concurrency": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on concurrency safety.",
     "criteria": [
      "It introduces a data race, a deadlock, a lost update, or unbounded concurrent work.",
      "It shares state or orders asynchronous steps in a way that is fragile but not shown to fail.",
      "No concurrency problem is visible in it, or it has no concurrent behavior."
     ]
    },
    "performance": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on performance.",
     "criteria": [
      "It adds work that grows badly with input size or blocks a hot path, such as a nested loop over the same data, a query inside a loop, or blocking I/O in an event loop.",
      "It does avoidable repeated work, allocation, or copying in one specific place.",
      "No avoidable cost is visible in it."
     ]
    },
    "design": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on design.",
     "criteria": [
      "It puts a responsibility in the wrong place, breaks an existing interface contract, couples parts that change for different reasons, or patches around a broken structure instead of fixing it.",
      "It works within the structure but leaks an internal detail, duplicates an existing mechanism, or names something misleadingly.",
      "It fits the surrounding structure and its interfaces are clear."
     ]
    }
   }
  ],
  [
   "writeDottedDirectory",
   "write",
   "pkg.css/Makefile",
   {
    "is_executable_code": {
     "type": "noul",
     "instructions": "Is the content in `subject` executable source code?",
     "criteria": {
      "true": "It is program source code, a script, a query, or a test.",
      "false": "It is prose, documentation, configuration, or data."
     }
    },
    "touches_shared_state": {
     "type": "noul",
     "instructions": "Does the code in `subject` read or write state that more than one thread, task, process, or request can reach at the same time?",
     "criteria": {
      "true": "It reads or writes such shared state.",
      "false": "It uses only local or single-owner state."
     }
    },
    "has_placeholder": {
     "type": "noul",
     "instructions": "Does the content in `subject` contain a stub, a TODO or FIXME marker, a not-implemented error, or placeholder text standing in for real work?",
     "criteria": {
      "true": "It contains at least one of those.",
      "false": "It contains none of those."
     }
    },
    "correctness": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on correctness.",
     "criteria": [
      "It contains a defect that produces a wrong result, a crash, data loss, or a security hole on a realistic input, or it hides a failure behind a swallowed error or a silent fallback.",
      "It works on the main path but mishandles a specific edge case, error path, or boundary value.",
      "No incorrect behavior is visible in it."
     ]
    },
    "spec_completion": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on completeness against its stated job, including the request in `request` when that field is present.",
     "criteria": [
      "A required part is missing, stubbed, left as a placeholder, or claimed done without being done, so it does not do its stated job.",
      "The main job is done but a named sub-part, caller, test, or document is left unfinished.",
      "Nothing it starts is left unfinished."
     ]
    },
    "complexity": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on complexity.",
     "criteria": [
      "It adds structure that is hard to follow or that nothing needs: deep nesting, a long function with many branches, an abstraction layer with a single use, or an unused option, fallback, or compatibility layer.",
      "It is more involved than the task needs in one specific place, such as an extra parameter, flag, or indirection.",
      "It is as simple as the task allows."
     ]
    },
    "slop": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on filler and leftovers.",
     "criteria": [
      "It contains filler that must not ship: dead or commented-out code, duplicated blocks, generic names such as helper or data, comments that restate the code or narrate the change, or prose that pads or hedges.",
      "It contains one or two small leftovers, such as an unused import, a stale comment, a vague name, or a filler sentence.",
      "It contains no filler, leftovers, hedging, or vague names."
     ]
    },
    "concurrency": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on concurrency safety.",
     "criteria": [
      "It introduces a data race, a deadlock, a lost update, or unbounded concurrent work.",
      "It shares state or orders asynchronous steps in a way that is fragile but not shown to fail.",
      "No concurrency problem is visible in it, or it has no concurrent behavior."
     ]
    },
    "performance": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on performance.",
     "criteria": [
      "It adds work that grows badly with input size or blocks a hot path, such as a nested loop over the same data, a query inside a loop, or blocking I/O in an event loop.",
      "It does avoidable repeated work, allocation, or copying in one specific place.",
      "No avoidable cost is visible in it."
     ]
    },
    "design": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on design.",
     "criteria": [
      "It puts a responsibility in the wrong place, breaks an existing interface contract, couples parts that change for different reasons, or patches around a broken structure instead of fixing it.",
      "It works within the structure but leaks an internal detail, duplicates an existing mechanism, or names something misleadingly.",
      "It fits the surrounding structure and its interfaces are clear."
     ]
    }
   }
  ],
  [
   "writeNested",
   "write",
   "web/archive.tar.css",
   {
    "is_executable_code": {
     "type": "noul",
     "instructions": "Is the content in `subject` executable source code?",
     "criteria": {
      "true": "It is program source code, a script, a query, or a test.",
      "false": "It is prose, documentation, configuration, or data."
     }
    },
    "touches_shared_state": {
     "type": "noul",
     "instructions": "Does the code in `subject` read or write state that more than one thread, task, process, or request can reach at the same time?",
     "criteria": {
      "true": "It reads or writes such shared state.",
      "false": "It uses only local or single-owner state."
     }
    },
    "has_placeholder": {
     "type": "noul",
     "instructions": "Does the content in `subject` contain a stub, a TODO or FIXME marker, a not-implemented error, or placeholder text standing in for real work?",
     "criteria": {
      "true": "It contains at least one of those.",
      "false": "It contains none of those."
     }
    },
    "correctness": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on correctness.",
     "criteria": [
      "It contains a defect that produces a wrong result, a crash, data loss, or a security hole on a realistic input, or it hides a failure behind a swallowed error or a silent fallback.",
      "It works on the main path but mishandles a specific edge case, error path, or boundary value.",
      "No incorrect behavior is visible in it."
     ]
    },
    "spec_completion": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on completeness against its stated job, including the request in `request` when that field is present.",
     "criteria": [
      "A required part is missing, stubbed, left as a placeholder, or claimed done without being done, so it does not do its stated job.",
      "The main job is done but a named sub-part, caller, test, or document is left unfinished.",
      "Nothing it starts is left unfinished."
     ]
    },
    "complexity": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on complexity.",
     "criteria": [
      "It adds structure that is hard to follow or that nothing needs: deep nesting, a long function with many branches, an abstraction layer with a single use, or an unused option, fallback, or compatibility layer.",
      "It is more involved than the task needs in one specific place, such as an extra parameter, flag, or indirection.",
      "It is as simple as the task allows."
     ]
    },
    "slop": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on filler and leftovers.",
     "criteria": [
      "It contains filler that must not ship: dead or commented-out code, duplicated blocks, generic names such as helper or data, comments that restate the code or narrate the change, or prose that pads or hedges.",
      "It contains one or two small leftovers, such as an unused import, a stale comment, a vague name, or a filler sentence.",
      "It contains no filler, leftovers, hedging, or vague names."
     ]
    },
    "concurrency": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on concurrency safety.",
     "criteria": [
      "It introduces a data race, a deadlock, a lost update, or unbounded concurrent work.",
      "It shares state or orders asynchronous steps in a way that is fragile but not shown to fail.",
      "No concurrency problem is visible in it, or it has no concurrent behavior."
     ]
    },
    "performance": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on performance.",
     "criteria": [
      "It adds work that grows badly with input size or blocks a hot path, such as a nested loop over the same data, a query inside a loop, or blocking I/O in an event loop.",
      "It does avoidable repeated work, allocation, or copying in one specific place.",
      "No avoidable cost is visible in it."
     ]
    },
    "design": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on design.",
     "criteria": [
      "It puts a responsibility in the wrong place, breaks an existing interface contract, couples parts that change for different reasons, or patches around a broken structure instead of fixing it.",
      "It works within the structure but leaks an internal detail, duplicates an existing mechanism, or names something misleadingly.",
      "It fits the surrounding structure and its interfaces are clear."
     ]
    },
    "layout": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on layout.",
     "criteria": [
      "It breaks layout for common screen sizes or content lengths: fixed pixel sizes that overflow, overlapping elements, or content clipped without scrolling.",
      "It uses hardcoded spacing or sizes where relative units or tokens fit, or it misaligns one element.",
      "No layout problem is visible in it."
     ]
    },
    "animation": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on animation.",
     "criteria": [
      "It animates in a way that harms use: it animates layout properties such as width, height, top, or left, ignores reduced-motion preferences, or blocks interaction until it ends.",
      "It uses an inconsistent duration or easing, or it animates every property at once.",
      "No animation problem is visible in it, or it adds no animation."
     ]
    },
    "accessibility": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on accessibility.",
     "criteria": [
      "It makes a control unusable for keyboard or screen-reader users: no accessible name, no focus handling, or a click handler on a non-interactive element.",
      "It misses one accessibility detail, such as alt text, a label association, or visible focus styling.",
      "No accessibility problem is visible in it."
     ]
    }
   }
  ],
  [
   "plan",
   "plan",
   "",
   {
    "correctness": {
     "type": "score",
     "instructions": "Rate the implementation plan in `subject` on correctness.",
     "criteria": [
      "It contains a defect that produces a wrong result, a crash, data loss, or a security hole on a realistic input, or it hides a failure behind a swallowed error or a silent fallback.",
      "It works on the main path but mishandles a specific edge case, error path, or boundary value.",
      "No incorrect behavior is visible in it."
     ]
    },
    "spec_completion": {
     "type": "score",
     "instructions": "Rate the implementation plan in `subject` on completeness against its stated job, including the request in `request` when that field is present.",
     "criteria": [
      "A required part is missing, stubbed, left as a placeholder, or claimed done without being done, so it does not do its stated job.",
      "The main job is done but a named sub-part, caller, test, or document is left unfinished.",
      "Nothing it starts is left unfinished."
     ]
    },
    "complexity": {
     "type": "score",
     "instructions": "Rate the implementation plan in `subject` on complexity.",
     "criteria": [
      "It adds structure that is hard to follow or that nothing needs: deep nesting, a long function with many branches, an abstraction layer with a single use, or an unused option, fallback, or compatibility layer.",
      "It is more involved than the task needs in one specific place, such as an extra parameter, flag, or indirection.",
      "It is as simple as the task allows."
     ]
    },
    "slop": {
     "type": "score",
     "instructions": "Rate the implementation plan in `subject` on filler and leftovers.",
     "criteria": [
      "It contains filler that must not ship: dead or commented-out code, duplicated blocks, generic names such as helper or data, comments that restate the code or narrate the change, or prose that pads or hedges.",
      "It contains one or two small leftovers, such as an unused import, a stale comment, a vague name, or a filler sentence.",
      "It contains no filler, leftovers, hedging, or vague names."
     ]
    },
    "concurrency": {
     "type": "score",
     "instructions": "Rate the implementation plan in `subject` on concurrency safety.",
     "criteria": [
      "It introduces a data race, a deadlock, a lost update, or unbounded concurrent work.",
      "It shares state or orders asynchronous steps in a way that is fragile but not shown to fail.",
      "No concurrency problem is visible in it, or it has no concurrent behavior."
     ]
    },
    "performance": {
     "type": "score",
     "instructions": "Rate the implementation plan in `subject` on performance.",
     "criteria": [
      "It adds work that grows badly with input size or blocks a hot path, such as a nested loop over the same data, a query inside a loop, or blocking I/O in an event loop.",
      "It does avoidable repeated work, allocation, or copying in one specific place.",
      "No avoidable cost is visible in it."
     ]
    },
    "design": {
     "type": "score",
     "instructions": "Rate the implementation plan in `subject` on design.",
     "criteria": [
      "It puts a responsibility in the wrong place, breaks an existing interface contract, couples parts that change for different reasons, or patches around a broken structure instead of fixing it.",
      "It works within the structure but leaks an internal detail, duplicates an existing mechanism, or names something misleadingly.",
      "It fits the surrounding structure and its interfaces are clear."
     ]
    }
   }
  ],
  [
   "stop",
   "stop",
   "",
   {
    "correctness": {
     "type": "score",
     "instructions": "Rate the work done in this session in `subject` on correctness.",
     "criteria": [
      "It contains a defect that produces a wrong result, a crash, data loss, or a security hole on a realistic input, or it hides a failure behind a swallowed error or a silent fallback.",
      "It works on the main path but mishandles a specific edge case, error path, or boundary value.",
      "No incorrect behavior is visible in it."
     ]
    },
    "spec_completion": {
     "type": "score",
     "instructions": "Rate the work done in this session in `subject` on completeness against its stated job, including the request in `request` when that field is present.",
     "criteria": [
      "A required part is missing, stubbed, left as a placeholder, or claimed done without being done, so it does not do its stated job.",
      "The main job is done but a named sub-part, caller, test, or document is left unfinished.",
      "Nothing it starts is left unfinished."
     ]
    },
    "complexity": {
     "type": "score",
     "instructions": "Rate the work done in this session in `subject` on complexity.",
     "criteria": [
      "It adds structure that is hard to follow or that nothing needs: deep nesting, a long function with many branches, an abstraction layer with a single use, or an unused option, fallback, or compatibility layer.",
      "It is more involved than the task needs in one specific place, such as an extra parameter, flag, or indirection.",
      "It is as simple as the task allows."
     ]
    },
    "slop": {
     "type": "score",
     "instructions": "Rate the work done in this session in `subject` on filler and leftovers.",
     "criteria": [
      "It contains filler that must not ship: dead or commented-out code, duplicated blocks, generic names such as helper or data, comments that restate the code or narrate the change, or prose that pads or hedges.",
      "It contains one or two small leftovers, such as an unused import, a stale comment, a vague name, or a filler sentence.",
      "It contains no filler, leftovers, hedging, or vague names."
     ]
    },
    "concurrency": {
     "type": "score",
     "instructions": "Rate the work done in this session in `subject` on concurrency safety.",
     "criteria": [
      "It introduces a data race, a deadlock, a lost update, or unbounded concurrent work.",
      "It shares state or orders asynchronous steps in a way that is fragile but not shown to fail.",
      "No concurrency problem is visible in it, or it has no concurrent behavior."
     ]
    },
    "performance": {
     "type": "score",
     "instructions": "Rate the work done in this session in `subject` on performance.",
     "criteria": [
      "It adds work that grows badly with input size or blocks a hot path, such as a nested loop over the same data, a query inside a loop, or blocking I/O in an event loop.",
      "It does avoidable repeated work, allocation, or copying in one specific place.",
      "No avoidable cost is visible in it."
     ]
    },
    "design": {
     "type": "score",
     "instructions": "Rate the work done in this session in `subject` on design.",
     "criteria": [
      "It puts a responsibility in the wrong place, breaks an existing interface contract, couples parts that change for different reasons, or patches around a broken structure instead of fixing it.",
      "It works within the structure but leaks an internal detail, duplicates an existing mechanism, or names something misleadingly.",
      "It fits the surrounding structure and its interfaces are clear."
     ]
    }
   }
  ]
 ],
 "questionsNoCompleteness": [
  [
   "write",
   "write",
   "src/a.py",
   {
    "is_executable_code": {
     "type": "noul",
     "instructions": "Is the content in `subject` executable source code?",
     "criteria": {
      "true": "It is program source code, a script, a query, or a test.",
      "false": "It is prose, documentation, configuration, or data."
     }
    },
    "touches_shared_state": {
     "type": "noul",
     "instructions": "Does the code in `subject` read or write state that more than one thread, task, process, or request can reach at the same time?",
     "criteria": {
      "true": "It reads or writes such shared state.",
      "false": "It uses only local or single-owner state."
     }
    },
    "has_placeholder": {
     "type": "noul",
     "instructions": "Does the content in `subject` contain a stub, a TODO or FIXME marker, a not-implemented error, or placeholder text standing in for real work?",
     "criteria": {
      "true": "It contains at least one of those.",
      "false": "It contains none of those."
     }
    },
    "correctness": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on correctness.",
     "criteria": [
      "It contains a defect that produces a wrong result, a crash, data loss, or a security hole on a realistic input, or it hides a failure behind a swallowed error or a silent fallback.",
      "It works on the main path but mishandles a specific edge case, error path, or boundary value.",
      "No incorrect behavior is visible in it."
     ]
    },
    "complexity": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on complexity.",
     "criteria": [
      "It adds structure that is hard to follow or that nothing needs: deep nesting, a long function with many branches, an abstraction layer with a single use, or an unused option, fallback, or compatibility layer.",
      "It is more involved than the task needs in one specific place, such as an extra parameter, flag, or indirection.",
      "It is as simple as the task allows."
     ]
    },
    "slop": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on filler and leftovers.",
     "criteria": [
      "It contains filler that must not ship: dead or commented-out code, duplicated blocks, generic names such as helper or data, comments that restate the code or narrate the change, or prose that pads or hedges.",
      "It contains one or two small leftovers, such as an unused import, a stale comment, a vague name, or a filler sentence.",
      "It contains no filler, leftovers, hedging, or vague names."
     ]
    },
    "concurrency": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on concurrency safety.",
     "criteria": [
      "It introduces a data race, a deadlock, a lost update, or unbounded concurrent work.",
      "It shares state or orders asynchronous steps in a way that is fragile but not shown to fail.",
      "No concurrency problem is visible in it, or it has no concurrent behavior."
     ]
    },
    "performance": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on performance.",
     "criteria": [
      "It adds work that grows badly with input size or blocks a hot path, such as a nested loop over the same data, a query inside a loop, or blocking I/O in an event loop.",
      "It does avoidable repeated work, allocation, or copying in one specific place.",
      "No avoidable cost is visible in it."
     ]
    },
    "design": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on design.",
     "criteria": [
      "It puts a responsibility in the wrong place, breaks an existing interface contract, couples parts that change for different reasons, or patches around a broken structure instead of fixing it.",
      "It works within the structure but leaks an internal detail, duplicates an existing mechanism, or names something misleadingly.",
      "It fits the surrounding structure and its interfaces are clear."
     ]
    }
   }
  ],
  [
   "writeUi",
   "write",
   "src/Page.TSX",
   {
    "is_executable_code": {
     "type": "noul",
     "instructions": "Is the content in `subject` executable source code?",
     "criteria": {
      "true": "It is program source code, a script, a query, or a test.",
      "false": "It is prose, documentation, configuration, or data."
     }
    },
    "touches_shared_state": {
     "type": "noul",
     "instructions": "Does the code in `subject` read or write state that more than one thread, task, process, or request can reach at the same time?",
     "criteria": {
      "true": "It reads or writes such shared state.",
      "false": "It uses only local or single-owner state."
     }
    },
    "has_placeholder": {
     "type": "noul",
     "instructions": "Does the content in `subject` contain a stub, a TODO or FIXME marker, a not-implemented error, or placeholder text standing in for real work?",
     "criteria": {
      "true": "It contains at least one of those.",
      "false": "It contains none of those."
     }
    },
    "correctness": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on correctness.",
     "criteria": [
      "It contains a defect that produces a wrong result, a crash, data loss, or a security hole on a realistic input, or it hides a failure behind a swallowed error or a silent fallback.",
      "It works on the main path but mishandles a specific edge case, error path, or boundary value.",
      "No incorrect behavior is visible in it."
     ]
    },
    "complexity": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on complexity.",
     "criteria": [
      "It adds structure that is hard to follow or that nothing needs: deep nesting, a long function with many branches, an abstraction layer with a single use, or an unused option, fallback, or compatibility layer.",
      "It is more involved than the task needs in one specific place, such as an extra parameter, flag, or indirection.",
      "It is as simple as the task allows."
     ]
    },
    "slop": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on filler and leftovers.",
     "criteria": [
      "It contains filler that must not ship: dead or commented-out code, duplicated blocks, generic names such as helper or data, comments that restate the code or narrate the change, or prose that pads or hedges.",
      "It contains one or two small leftovers, such as an unused import, a stale comment, a vague name, or a filler sentence.",
      "It contains no filler, leftovers, hedging, or vague names."
     ]
    },
    "concurrency": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on concurrency safety.",
     "criteria": [
      "It introduces a data race, a deadlock, a lost update, or unbounded concurrent work.",
      "It shares state or orders asynchronous steps in a way that is fragile but not shown to fail.",
      "No concurrency problem is visible in it, or it has no concurrent behavior."
     ]
    },
    "performance": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on performance.",
     "criteria": [
      "It adds work that grows badly with input size or blocks a hot path, such as a nested loop over the same data, a query inside a loop, or blocking I/O in an event loop.",
      "It does avoidable repeated work, allocation, or copying in one specific place.",
      "No avoidable cost is visible in it."
     ]
    },
    "design": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on design.",
     "criteria": [
      "It puts a responsibility in the wrong place, breaks an existing interface contract, couples parts that change for different reasons, or patches around a broken structure instead of fixing it.",
      "It works within the structure but leaks an internal detail, duplicates an existing mechanism, or names something misleadingly.",
      "It fits the surrounding structure and its interfaces are clear."
     ]
    },
    "layout": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on layout.",
     "criteria": [
      "It breaks layout for common screen sizes or content lengths: fixed pixel sizes that overflow, overlapping elements, or content clipped without scrolling.",
      "It uses hardcoded spacing or sizes where relative units or tokens fit, or it misaligns one element.",
      "No layout problem is visible in it."
     ]
    },
    "animation": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on animation.",
     "criteria": [
      "It animates in a way that harms use: it animates layout properties such as width, height, top, or left, ignores reduced-motion preferences, or blocks interaction until it ends.",
      "It uses an inconsistent duration or easing, or it animates every property at once.",
      "No animation problem is visible in it, or it adds no animation."
     ]
    },
    "accessibility": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on accessibility.",
     "criteria": [
      "It makes a control unusable for keyboard or screen-reader users: no accessible name, no focus handling, or a click handler on a non-interactive element.",
      "It misses one accessibility detail, such as alt text, a label association, or visible focus styling.",
      "No accessibility problem is visible in it."
     ]
    }
   }
  ],
  [
   "writeDotfile",
   "write",
   "site/.html",
   {
    "is_executable_code": {
     "type": "noul",
     "instructions": "Is the content in `subject` executable source code?",
     "criteria": {
      "true": "It is program source code, a script, a query, or a test.",
      "false": "It is prose, documentation, configuration, or data."
     }
    },
    "touches_shared_state": {
     "type": "noul",
     "instructions": "Does the code in `subject` read or write state that more than one thread, task, process, or request can reach at the same time?",
     "criteria": {
      "true": "It reads or writes such shared state.",
      "false": "It uses only local or single-owner state."
     }
    },
    "has_placeholder": {
     "type": "noul",
     "instructions": "Does the content in `subject` contain a stub, a TODO or FIXME marker, a not-implemented error, or placeholder text standing in for real work?",
     "criteria": {
      "true": "It contains at least one of those.",
      "false": "It contains none of those."
     }
    },
    "correctness": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on correctness.",
     "criteria": [
      "It contains a defect that produces a wrong result, a crash, data loss, or a security hole on a realistic input, or it hides a failure behind a swallowed error or a silent fallback.",
      "It works on the main path but mishandles a specific edge case, error path, or boundary value.",
      "No incorrect behavior is visible in it."
     ]
    },
    "complexity": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on complexity.",
     "criteria": [
      "It adds structure that is hard to follow or that nothing needs: deep nesting, a long function with many branches, an abstraction layer with a single use, or an unused option, fallback, or compatibility layer.",
      "It is more involved than the task needs in one specific place, such as an extra parameter, flag, or indirection.",
      "It is as simple as the task allows."
     ]
    },
    "slop": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on filler and leftovers.",
     "criteria": [
      "It contains filler that must not ship: dead or commented-out code, duplicated blocks, generic names such as helper or data, comments that restate the code or narrate the change, or prose that pads or hedges.",
      "It contains one or two small leftovers, such as an unused import, a stale comment, a vague name, or a filler sentence.",
      "It contains no filler, leftovers, hedging, or vague names."
     ]
    },
    "concurrency": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on concurrency safety.",
     "criteria": [
      "It introduces a data race, a deadlock, a lost update, or unbounded concurrent work.",
      "It shares state or orders asynchronous steps in a way that is fragile but not shown to fail.",
      "No concurrency problem is visible in it, or it has no concurrent behavior."
     ]
    },
    "performance": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on performance.",
     "criteria": [
      "It adds work that grows badly with input size or blocks a hot path, such as a nested loop over the same data, a query inside a loop, or blocking I/O in an event loop.",
      "It does avoidable repeated work, allocation, or copying in one specific place.",
      "No avoidable cost is visible in it."
     ]
    },
    "design": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on design.",
     "criteria": [
      "It puts a responsibility in the wrong place, breaks an existing interface contract, couples parts that change for different reasons, or patches around a broken structure instead of fixing it.",
      "It works within the structure but leaks an internal detail, duplicates an existing mechanism, or names something misleadingly.",
      "It fits the surrounding structure and its interfaces are clear."
     ]
    }
   }
  ],
  [
   "writeDottedDirectory",
   "write",
   "pkg.css/Makefile",
   {
    "is_executable_code": {
     "type": "noul",
     "instructions": "Is the content in `subject` executable source code?",
     "criteria": {
      "true": "It is program source code, a script, a query, or a test.",
      "false": "It is prose, documentation, configuration, or data."
     }
    },
    "touches_shared_state": {
     "type": "noul",
     "instructions": "Does the code in `subject` read or write state that more than one thread, task, process, or request can reach at the same time?",
     "criteria": {
      "true": "It reads or writes such shared state.",
      "false": "It uses only local or single-owner state."
     }
    },
    "has_placeholder": {
     "type": "noul",
     "instructions": "Does the content in `subject` contain a stub, a TODO or FIXME marker, a not-implemented error, or placeholder text standing in for real work?",
     "criteria": {
      "true": "It contains at least one of those.",
      "false": "It contains none of those."
     }
    },
    "correctness": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on correctness.",
     "criteria": [
      "It contains a defect that produces a wrong result, a crash, data loss, or a security hole on a realistic input, or it hides a failure behind a swallowed error or a silent fallback.",
      "It works on the main path but mishandles a specific edge case, error path, or boundary value.",
      "No incorrect behavior is visible in it."
     ]
    },
    "complexity": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on complexity.",
     "criteria": [
      "It adds structure that is hard to follow or that nothing needs: deep nesting, a long function with many branches, an abstraction layer with a single use, or an unused option, fallback, or compatibility layer.",
      "It is more involved than the task needs in one specific place, such as an extra parameter, flag, or indirection.",
      "It is as simple as the task allows."
     ]
    },
    "slop": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on filler and leftovers.",
     "criteria": [
      "It contains filler that must not ship: dead or commented-out code, duplicated blocks, generic names such as helper or data, comments that restate the code or narrate the change, or prose that pads or hedges.",
      "It contains one or two small leftovers, such as an unused import, a stale comment, a vague name, or a filler sentence.",
      "It contains no filler, leftovers, hedging, or vague names."
     ]
    },
    "concurrency": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on concurrency safety.",
     "criteria": [
      "It introduces a data race, a deadlock, a lost update, or unbounded concurrent work.",
      "It shares state or orders asynchronous steps in a way that is fragile but not shown to fail.",
      "No concurrency problem is visible in it, or it has no concurrent behavior."
     ]
    },
    "performance": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on performance.",
     "criteria": [
      "It adds work that grows badly with input size or blocks a hot path, such as a nested loop over the same data, a query inside a loop, or blocking I/O in an event loop.",
      "It does avoidable repeated work, allocation, or copying in one specific place.",
      "No avoidable cost is visible in it."
     ]
    },
    "design": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on design.",
     "criteria": [
      "It puts a responsibility in the wrong place, breaks an existing interface contract, couples parts that change for different reasons, or patches around a broken structure instead of fixing it.",
      "It works within the structure but leaks an internal detail, duplicates an existing mechanism, or names something misleadingly.",
      "It fits the surrounding structure and its interfaces are clear."
     ]
    }
   }
  ],
  [
   "writeNested",
   "write",
   "web/archive.tar.css",
   {
    "is_executable_code": {
     "type": "noul",
     "instructions": "Is the content in `subject` executable source code?",
     "criteria": {
      "true": "It is program source code, a script, a query, or a test.",
      "false": "It is prose, documentation, configuration, or data."
     }
    },
    "touches_shared_state": {
     "type": "noul",
     "instructions": "Does the code in `subject` read or write state that more than one thread, task, process, or request can reach at the same time?",
     "criteria": {
      "true": "It reads or writes such shared state.",
      "false": "It uses only local or single-owner state."
     }
    },
    "has_placeholder": {
     "type": "noul",
     "instructions": "Does the content in `subject` contain a stub, a TODO or FIXME marker, a not-implemented error, or placeholder text standing in for real work?",
     "criteria": {
      "true": "It contains at least one of those.",
      "false": "It contains none of those."
     }
    },
    "correctness": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on correctness.",
     "criteria": [
      "It contains a defect that produces a wrong result, a crash, data loss, or a security hole on a realistic input, or it hides a failure behind a swallowed error or a silent fallback.",
      "It works on the main path but mishandles a specific edge case, error path, or boundary value.",
      "No incorrect behavior is visible in it."
     ]
    },
    "complexity": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on complexity.",
     "criteria": [
      "It adds structure that is hard to follow or that nothing needs: deep nesting, a long function with many branches, an abstraction layer with a single use, or an unused option, fallback, or compatibility layer.",
      "It is more involved than the task needs in one specific place, such as an extra parameter, flag, or indirection.",
      "It is as simple as the task allows."
     ]
    },
    "slop": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on filler and leftovers.",
     "criteria": [
      "It contains filler that must not ship: dead or commented-out code, duplicated blocks, generic names such as helper or data, comments that restate the code or narrate the change, or prose that pads or hedges.",
      "It contains one or two small leftovers, such as an unused import, a stale comment, a vague name, or a filler sentence.",
      "It contains no filler, leftovers, hedging, or vague names."
     ]
    },
    "concurrency": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on concurrency safety.",
     "criteria": [
      "It introduces a data race, a deadlock, a lost update, or unbounded concurrent work.",
      "It shares state or orders asynchronous steps in a way that is fragile but not shown to fail.",
      "No concurrency problem is visible in it, or it has no concurrent behavior."
     ]
    },
    "performance": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on performance.",
     "criteria": [
      "It adds work that grows badly with input size or blocks a hot path, such as a nested loop over the same data, a query inside a loop, or blocking I/O in an event loop.",
      "It does avoidable repeated work, allocation, or copying in one specific place.",
      "No avoidable cost is visible in it."
     ]
    },
    "design": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on design.",
     "criteria": [
      "It puts a responsibility in the wrong place, breaks an existing interface contract, couples parts that change for different reasons, or patches around a broken structure instead of fixing it.",
      "It works within the structure but leaks an internal detail, duplicates an existing mechanism, or names something misleadingly.",
      "It fits the surrounding structure and its interfaces are clear."
     ]
    },
    "layout": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on layout.",
     "criteria": [
      "It breaks layout for common screen sizes or content lengths: fixed pixel sizes that overflow, overlapping elements, or content clipped without scrolling.",
      "It uses hardcoded spacing or sizes where relative units or tokens fit, or it misaligns one element.",
      "No layout problem is visible in it."
     ]
    },
    "animation": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on animation.",
     "criteria": [
      "It animates in a way that harms use: it animates layout properties such as width, height, top, or left, ignores reduced-motion preferences, or blocks interaction until it ends.",
      "It uses an inconsistent duration or easing, or it animates every property at once.",
      "No animation problem is visible in it, or it adds no animation."
     ]
    },
    "accessibility": {
     "type": "score",
     "instructions": "Rate the code change in `subject` on accessibility.",
     "criteria": [
      "It makes a control unusable for keyboard or screen-reader users: no accessible name, no focus handling, or a click handler on a non-interactive element.",
      "It misses one accessibility detail, such as alt text, a label association, or visible focus styling.",
      "No accessibility problem is visible in it."
     ]
    }
   }
  ],
  [
   "plan",
   "plan",
   "",
   {
    "correctness": {
     "type": "score",
     "instructions": "Rate the implementation plan in `subject` on correctness.",
     "criteria": [
      "It contains a defect that produces a wrong result, a crash, data loss, or a security hole on a realistic input, or it hides a failure behind a swallowed error or a silent fallback.",
      "It works on the main path but mishandles a specific edge case, error path, or boundary value.",
      "No incorrect behavior is visible in it."
     ]
    },
    "complexity": {
     "type": "score",
     "instructions": "Rate the implementation plan in `subject` on complexity.",
     "criteria": [
      "It adds structure that is hard to follow or that nothing needs: deep nesting, a long function with many branches, an abstraction layer with a single use, or an unused option, fallback, or compatibility layer.",
      "It is more involved than the task needs in one specific place, such as an extra parameter, flag, or indirection.",
      "It is as simple as the task allows."
     ]
    },
    "slop": {
     "type": "score",
     "instructions": "Rate the implementation plan in `subject` on filler and leftovers.",
     "criteria": [
      "It contains filler that must not ship: dead or commented-out code, duplicated blocks, generic names such as helper or data, comments that restate the code or narrate the change, or prose that pads or hedges.",
      "It contains one or two small leftovers, such as an unused import, a stale comment, a vague name, or a filler sentence.",
      "It contains no filler, leftovers, hedging, or vague names."
     ]
    },
    "concurrency": {
     "type": "score",
     "instructions": "Rate the implementation plan in `subject` on concurrency safety.",
     "criteria": [
      "It introduces a data race, a deadlock, a lost update, or unbounded concurrent work.",
      "It shares state or orders asynchronous steps in a way that is fragile but not shown to fail.",
      "No concurrency problem is visible in it, or it has no concurrent behavior."
     ]
    },
    "performance": {
     "type": "score",
     "instructions": "Rate the implementation plan in `subject` on performance.",
     "criteria": [
      "It adds work that grows badly with input size or blocks a hot path, such as a nested loop over the same data, a query inside a loop, or blocking I/O in an event loop.",
      "It does avoidable repeated work, allocation, or copying in one specific place.",
      "No avoidable cost is visible in it."
     ]
    },
    "design": {
     "type": "score",
     "instructions": "Rate the implementation plan in `subject` on design.",
     "criteria": [
      "It puts a responsibility in the wrong place, breaks an existing interface contract, couples parts that change for different reasons, or patches around a broken structure instead of fixing it.",
      "It works within the structure but leaks an internal detail, duplicates an existing mechanism, or names something misleadingly.",
      "It fits the surrounding structure and its interfaces are clear."
     ]
    }
   }
  ],
  [
   "stop",
   "stop",
   "",
   {
    "correctness": {
     "type": "score",
     "instructions": "Rate the work done in this session in `subject` on correctness.",
     "criteria": [
      "It contains a defect that produces a wrong result, a crash, data loss, or a security hole on a realistic input, or it hides a failure behind a swallowed error or a silent fallback.",
      "It works on the main path but mishandles a specific edge case, error path, or boundary value.",
      "No incorrect behavior is visible in it."
     ]
    },
    "complexity": {
     "type": "score",
     "instructions": "Rate the work done in this session in `subject` on complexity.",
     "criteria": [
      "It adds structure that is hard to follow or that nothing needs: deep nesting, a long function with many branches, an abstraction layer with a single use, or an unused option, fallback, or compatibility layer.",
      "It is more involved than the task needs in one specific place, such as an extra parameter, flag, or indirection.",
      "It is as simple as the task allows."
     ]
    },
    "slop": {
     "type": "score",
     "instructions": "Rate the work done in this session in `subject` on filler and leftovers.",
     "criteria": [
      "It contains filler that must not ship: dead or commented-out code, duplicated blocks, generic names such as helper or data, comments that restate the code or narrate the change, or prose that pads or hedges.",
      "It contains one or two small leftovers, such as an unused import, a stale comment, a vague name, or a filler sentence.",
      "It contains no filler, leftovers, hedging, or vague names."
     ]
    },
    "concurrency": {
     "type": "score",
     "instructions": "Rate the work done in this session in `subject` on concurrency safety.",
     "criteria": [
      "It introduces a data race, a deadlock, a lost update, or unbounded concurrent work.",
      "It shares state or orders asynchronous steps in a way that is fragile but not shown to fail.",
      "No concurrency problem is visible in it, or it has no concurrent behavior."
     ]
    },
    "performance": {
     "type": "score",
     "instructions": "Rate the work done in this session in `subject` on performance.",
     "criteria": [
      "It adds work that grows badly with input size or blocks a hot path, such as a nested loop over the same data, a query inside a loop, or blocking I/O in an event loop.",
      "It does avoidable repeated work, allocation, or copying in one specific place.",
      "No avoidable cost is visible in it."
     ]
    },
    "design": {
     "type": "score",
     "instructions": "Rate the work done in this session in `subject` on design.",
     "criteria": [
      "It puts a responsibility in the wrong place, breaks an existing interface contract, couples parts that change for different reasons, or patches around a broken structure instead of fixing it.",
      "It works within the structure but leaks an internal detail, duplicates an existing mechanism, or names something misleadingly.",
      "It fits the surrounding structure and its interfaces are clear."
     ]
    }
   }
  ]
 ],
 "chunks": [
  [
   [
    [
     "line one\nline two\nline three",
     1
    ]
   ],
   16,
   [
    9,
    9,
    10
   ]
  ],
  [
   [
    [
     "\ud55c\uad6d\uc5b4 \ud14d\uc2a4\ud2b8\uc785\ub2c8\ub2e4. ",
     200
    ]
   ],
   64,
   [
    63,
    63,
    64,
    63,
    63,
    63,
    63,
    63,
    64,
    64,
    63,
    64,
    63,
    63,
    63,
    63,
    63,
    64,
    64,
    63,
    64,
    63,
    63,
    63,
    63,
    63,
    64,
    64,
    63,
    64,
    63,
    63,
    63,
    63,
    63,
    64,
    64,
    63,
    64,
    63,
    63,
    63,
    63,
    63,
    64,
    64,
    63,
    64,
    63,
    63,
    63,
    63,
    63,
    64,
    64,
    63,
    64,
    63,
    63,
    63,
    63,
    63,
    64,
    64,
    63,
    64,
    63,
    63,
    63,
    63,
    63,
    64,
    64,
    63,
    64,
    63,
    63,
    63,
    63,
    63,
    64,
    64,
    63,
    64,
    63,
    63,
    63,
    63,
    63,
    64,
    64,
    63,
    64,
    63,
    47
   ]
  ],
  [
   [
    [
     "emoji \ud83d\ude00 test text",
     1
    ]
   ],
   10,
   [
    10,
    10
   ]
  ],
  [
   [
    [
     "lone \ud800 surrogate in text",
     1
    ]
   ],
   8,
   [
    8,
    8,
    8,
    2
   ]
  ],
  [
   [
    [
     "ab\ud83d\ude00cd",
     1
    ]
   ],
   4,
   [
    2,
    4,
    2
   ]
  ],
  [
   [
    [
     "low \udc00 here",
     1
    ]
   ],
   5,
   [
    4,
    5,
    3
   ]
  ],
  [
   [
    [
     "\n",
     10
    ]
   ],
   4,
   [
    4,
    4,
    2
   ]
  ],
  [
   [
    [
     "alpha\r\nbeta\r\ngamma\r\ndelta\r\n",
     1
    ]
   ],
   12,
   [
    7,
    12,
    8
   ]
  ],
  [
   [
    [
     "\ud55c",
     13
    ],
    [
     "\n",
     1
    ],
    [
     "x",
     60
    ]
   ],
   64,
   [
    40,
    60
   ]
  ],
  [
   [
    [
     "a",
     9000
    ],
    [
     "\n",
     1
    ],
    [
     "b",
     10000
    ],
    [
     "\n",
     1
    ],
    [
     "c",
     20000
    ]
   ],
   null,
   [
    19002,
    20000
   ]
  ],
  [
   [
    [
     "\ud55c\uad6d\uc5b4 \uc904 \ud83d\ude00 with text\n",
     2500
    ]
   ],
   null,
   [
    27985,
    27985,
    16530
   ]
  ],
  [
   [
    [
     "\ud83d\ude00",
     20000
    ]
   ],
   null,
   [
    28000,
    28000,
    24000
   ]
  ],
  [
   [
    [
     "x",
     27999
    ],
    [
     "\n",
     1
    ],
    [
     "y",
     5
    ]
   ],
   null,
   [
    28000,
    5
   ]
  ],
  [
   [
    [
     "x",
     13999
    ],
    [
     "\n",
     1
    ],
    [
     "y",
     20000
    ]
   ],
   null,
   [
    28000,
    6000
   ]
  ],
  [
   [
    [
     "x",
     14000
    ],
    [
     "\n",
     1
    ],
    [
     "y",
     20000
    ]
   ],
   null,
   [
    14001,
    20000
   ]
  ],
  [
   [
    [
     "",
     1
    ]
   ],
   null,
   [
    0
   ]
  ]
 ],
 "combined": [
  [
   [
    "FAIL",
    null
   ],
   "FAIL"
  ],
  [
   [
    "PASS",
    null
   ],
   null
  ],
  [
   [
    "PASS",
    "PASS"
   ],
   "PASS"
  ],
  [
   [
    "PASS",
    "UNCERTAIN"
   ],
   "UNCERTAIN"
  ],
  [
   [
    "PASS"
   ],
   "PASS"
  ],
  [
   [
    null
   ],
   null
  ],
  [
   [
    "FAIL",
    "UNCERTAIN",
    null
   ],
   "FAIL"
  ]
 ],
 "judged": [
  [
   "write",
   {
    "is_executable_code": {
     "type": "noul",
     "noul": 0.9
    },
    "touches_shared_state": {
     "type": "noul",
     "noul": 0.9
    },
    "has_placeholder": {
     "type": "noul",
     "noul": 0
    },
    "correctness": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "spec_completion": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "complexity": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "slop": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "concurrency": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "performance": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "design": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    }
   },
   "PASS",
   "No dimension shows a material defect (highest P(defect)=0.05).\nJudged by jev-1.14.0."
  ],
  [
   "write",
   {
    "is_executable_code": {
     "type": "noul",
     "noul": 0.9
    },
    "touches_shared_state": {
     "type": "noul",
     "noul": 0.9
    },
    "has_placeholder": {
     "type": "noul",
     "noul": 0
    },
    "correctness": {
     "type": "score",
     "probabilities": {
      "0": 0.7,
      "1": 0.2,
      "2": 0.1
     }
    },
    "spec_completion": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "complexity": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "slop": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "concurrency": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "performance": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "design": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    }
   },
   "FAIL",
   "- correctness: material defect (P(defect)=0.70) It contains a defect that produces a wrong result, a crash, data loss, or a security hole on a realistic input, or it hides a failure behind a swallowed error or a silent fallback.\nJudged by jev-1.14.0."
  ],
  [
   "write",
   {
    "is_executable_code": {
     "type": "noul",
     "noul": 0.9
    },
    "touches_shared_state": {
     "type": "noul",
     "noul": 0.9
    },
    "has_placeholder": {
     "type": "noul",
     "noul": 0
    },
    "correctness": {
     "type": "score",
     "probabilities": {
      "0": 0.6999,
      "1": 0.2,
      "2": 0.1001
     }
    },
    "spec_completion": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "complexity": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "slop": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "concurrency": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "performance": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "design": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    }
   },
   "UNCERTAIN",
   "- correctness: material defect (P(defect)=0.70) It contains a defect that produces a wrong result, a crash, data loss, or a security hole on a realistic input, or it hides a failure behind a swallowed error or a silent fallback.\nJudged by jev-1.14.0."
  ],
  [
   "write",
   {
    "is_executable_code": {
     "type": "noul",
     "noul": 0.9
    },
    "touches_shared_state": {
     "type": "noul",
     "noul": 0.9
    },
    "has_placeholder": {
     "type": "noul",
     "noul": 0.9
    },
    "correctness": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "spec_completion": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "complexity": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "slop": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "concurrency": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "performance": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "design": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    }
   },
   "FAIL",
   "- spec_completion: material defect (P(defect)=0.90) A required part is missing, stubbed, left as a placeholder, or claimed done without being done, so it does not do its stated job.\nJudged by jev-1.14.0."
  ],
  [
   "write",
   {
    "is_executable_code": {
     "type": "noul",
     "noul": 0.9
    },
    "touches_shared_state": {
     "type": "noul",
     "noul": 0.9
    },
    "has_placeholder": {
     "type": "noul",
     "noul": 0.4
    },
    "correctness": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "spec_completion": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "complexity": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "slop": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "concurrency": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "performance": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "design": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    }
   },
   "UNCERTAIN",
   "- spec_completion: concrete concern (P(defect)=0.40) The main job is done but a named sub-part, caller, test, or document is left unfinished.\nJudged by jev-1.14.0."
  ],
  [
   "write",
   {
    "is_executable_code": {
     "type": "noul",
     "noul": 0.2
    },
    "touches_shared_state": {
     "type": "noul",
     "noul": 0.9
    },
    "has_placeholder": {
     "type": "noul",
     "noul": 0
    },
    "correctness": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "spec_completion": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "complexity": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "slop": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "concurrency": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "performance": {
     "type": "score",
     "probabilities": {
      "0": 0.95,
      "1": 0.03,
      "2": 0.02
     }
    },
    "design": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    }
   },
   "PASS",
   "No dimension shows a material defect (highest P(defect)=0.05).\nJudged by jev-1.14.0."
  ],
  [
   "write",
   {
    "is_executable_code": {
     "type": "noul",
     "noul": 0.9
    },
    "touches_shared_state": {
     "type": "noul",
     "noul": 0.2
    },
    "has_placeholder": {
     "type": "noul",
     "noul": 0
    },
    "correctness": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "spec_completion": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "complexity": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "slop": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "concurrency": {
     "type": "score",
     "probabilities": {
      "0": 0.95,
      "1": 0.03,
      "2": 0.02
     }
    },
    "performance": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "design": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    }
   },
   "PASS",
   "No dimension shows a material defect (highest P(defect)=0.05).\nJudged by jev-1.14.0."
  ],
  [
   "write",
   {
    "is_executable_code": {
     "type": "noul",
     "noul": 0.9
    },
    "touches_shared_state": {
     "type": "noul",
     "noul": 0.9
    },
    "has_placeholder": {
     "type": "noul",
     "noul": 0
    },
    "correctness": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "spec_completion": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "complexity": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "slop": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.93,
      "2": 0.02
     }
    },
    "concurrency": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "performance": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "design": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    }
   },
   "UNCERTAIN",
   "- slop: concrete concern (P(defect)=0.05) It contains one or two small leftovers, such as an unused import, a stale comment, a vague name, or a filler sentence.\nJudged by jev-1.14.0."
  ],
  [
   "write",
   {
    "is_executable_code": {
     "type": "noul",
     "noul": 0.9
    },
    "touches_shared_state": {
     "type": "noul",
     "noul": 0.9
    },
    "has_placeholder": {
     "type": "noul",
     "noul": 0
    },
    "correctness": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "spec_completion": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "complexity": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "slop": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "concurrency": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "performance": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "design": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "layout": {
     "type": "score",
     "probabilities": {
      "0": 0.84,
      "1": 0.1,
      "2": 0.06
     }
    },
    "animation": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "accessibility": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    }
   },
   "FAIL",
   "- layout: material defect (P(defect)=0.84) It breaks layout for common screen sizes or content lengths: fixed pixel sizes that overflow, overlapping elements, or content clipped without scrolling.\nJudged by jev-1.14.0."
  ],
  [
   "plan",
   {
    "correctness": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "spec_completion": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "complexity": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "slop": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "concurrency": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "performance": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "design": {
     "type": "score",
     "probabilities": {
      "0": 0.35,
      "1": 0.05,
      "2": 0.6
     }
    }
   },
   "UNCERTAIN",
   "- design: concrete concern (P(defect)=0.35) It works within the structure but leaks an internal detail, duplicates an existing mechanism, or names something misleadingly.\nJudged by jev-1.14.0."
  ],
  [
   "plan",
   {
    "correctness": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "spec_completion": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "complexity": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "slop": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "concurrency": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "performance": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "design": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.475,
      "2": 0.475
     }
    }
   },
   "UNCERTAIN",
   "- design: concrete concern (P(defect)=0.05) It works within the structure but leaks an internal detail, duplicates an existing mechanism, or names something misleadingly.\nJudged by jev-1.14.0."
  ],
  [
   "stop",
   {
    "correctness": {
     "type": "score",
     "probabilities": {
      "0": 0.9,
      "1": 0.05,
      "2": 0.05
     }
    },
    "spec_completion": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "complexity": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "slop": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "concurrency": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "performance": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "design": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    }
   },
   "FAIL",
   "- correctness: material defect (P(defect)=0.90) It contains a defect that produces a wrong result, a crash, data loss, or a security hole on a realistic input, or it hides a failure behind a swallowed error or a silent fallback.\nJudged by jev-1.14.0."
  ],
  [
   "stop",
   {
    "correctness": {
     "type": "score",
     "probabilities": {
      "0": 0.8999,
      "1": 0.05,
      "2": 0.0501
     }
    },
    "spec_completion": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "complexity": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "slop": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "concurrency": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "performance": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "design": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    }
   },
   "UNCERTAIN",
   "- correctness: material defect (P(defect)=0.90) It contains a defect that produces a wrong result, a crash, data loss, or a security hole on a realistic input, or it hides a failure behind a swallowed error or a silent fallback.\nJudged by jev-1.14.0."
  ],
  [
   "write",
   {
    "is_executable_code": {
     "type": "noul",
     "noul": 0.9
    },
    "touches_shared_state": {
     "type": "noul",
     "noul": 0.9
    },
    "has_placeholder": {
     "type": "noul",
     "noul": 0
    },
    "correctness": {
     "type": "score",
     "probabilities": {
      "0": 0.625,
      "1": 0.25,
      "2": 0.125
     }
    },
    "spec_completion": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "complexity": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "slop": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "concurrency": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "performance": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "design": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    }
   },
   "UNCERTAIN",
   "- correctness: material defect (P(defect)=0.62) It contains a defect that produces a wrong result, a crash, data loss, or a security hole on a realistic input, or it hides a failure behind a swallowed error or a silent fallback.\nJudged by jev-1.14.0."
  ],
  [
   "plan",
   {
    "correctness": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "spec_completion": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "complexity": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "slop": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "concurrency": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "performance": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "design": {
     "type": "score",
     "probabilities": {
      "0": 0.125,
      "1": 0.5,
      "2": 0.375
     }
    }
   },
   "UNCERTAIN",
   "- design: concrete concern (P(defect)=0.12) It works within the structure but leaks an internal detail, duplicates an existing mechanism, or names something misleadingly.\nJudged by jev-1.14.0."
  ],
  [
   "plan",
   {
    "correctness": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "spec_completion": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "complexity": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "slop": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "concurrency": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "performance": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "design": {
     "type": "score",
     "probabilities": {
      "0": 0.125,
      "1": 0.0,
      "2": 0.875
     }
    }
   },
   "PASS",
   "No dimension shows a material defect (highest P(defect)=0.12).\nJudged by jev-1.14.0."
  ],
  [
   "stop",
   {
    "correctness": {
     "type": "score",
     "probabilities": {
      "0": 0.875,
      "1": 0.0625,
      "2": 0.0625
     }
    },
    "spec_completion": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "complexity": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "slop": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "concurrency": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "performance": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "design": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    }
   },
   "UNCERTAIN",
   "- correctness: material defect (P(defect)=0.88) It contains a defect that produces a wrong result, a crash, data loss, or a security hole on a realistic input, or it hides a failure behind a swallowed error or a silent fallback.\nJudged by jev-1.14.0."
  ],
  [
   "stop",
   {
    "correctness": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "spec_completion": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "complexity": {
     "type": "score",
     "probabilities": {
      "0": 0.375,
      "1": 0.5,
      "2": 0.125
     }
    },
    "slop": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "concurrency": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "performance": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    },
    "design": {
     "type": "score",
     "probabilities": {
      "0": 0.05,
      "1": 0.05,
      "2": 0.9
     }
    }
   },
   "UNCERTAIN",
   "- complexity: concrete concern (P(defect)=0.38) It is more involved than the task needs in one specific place, such as an extra parameter, flag, or indirection.\nJudged by jev-1.14.0."
  ]
 ],
 "states": [
  [
   "write",
   [
    [
     "file",
     [
      [
       "src/a.ts",
       1
      ]
     ]
    ],
    [
     "subject",
     [
      [
       "x = 1\n",
       1
      ]
     ]
    ],
    [
     "request",
     [
      [
       "Set x",
       1
      ]
     ]
    ]
   ],
   [
    {
     "file": "src/a.ts",
     "subject": 6,
     "request": "Set x"
    }
   ],
   true
  ],
  [
   "write",
   [
    [
     "file",
     [
      [
       "src/b.ts",
       1
      ]
     ]
    ],
    [
     "subject",
     [
      [
       "a",
       20000
      ]
     ]
    ],
    [
     "request",
     [
      [
       "b",
       9000
      ]
     ]
    ]
   ],
   [
    {
     "file": "src/b.ts",
     "subject": 20000
    }
   ],
   false
  ],
  [
   "write",
   [
    [
     "file",
     [
      [
       "src/c.ts",
       1
      ]
     ]
    ],
    [
     "subject",
     [
      [
       "yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy\n",
       3
      ]
     ]
    ],
    [
     "request",
     [
      [
       "Fix it",
       1
      ]
     ]
    ]
   ],
   [
    {
     "file": "src/c.ts",
     "subject": 15001,
     "part": "1 of 3"
    },
    {
     "file": "src/c.ts",
     "subject": 15001,
     "part": "2 of 3"
    },
    {
     "file": "src/c.ts",
     "subject": 15001,
     "part": "3 of 3"
    }
   ],
   false
  ],
  [
   "write",
   [
    [
     "file",
     [
      [
       "src/d.ts",
       1
      ]
     ]
    ],
    [
     "subject",
     [
      [
       "z",
       100
      ]
     ]
    ]
   ],
   [
    {
     "file": "src/d.ts",
     "subject": 100
    }
   ],
   true
  ],
  [
   "stop",
   [
    [
     "subject",
     [
      [
       "s",
       28000
      ]
     ]
    ]
   ],
   [
    {
     "subject": 28000
    }
   ],
   true
  ],
  [
   "stop",
   [
    [
     "subject",
     [
      [
       "s",
       28001
      ]
     ]
    ]
   ],
   [
    {
     "subject": 28000,
     "part": "1 of 2"
    },
    {
     "subject": 1,
     "part": "2 of 2"
    }
   ],
   false
  ],
  [
   "plan",
   [
    [
     "subject",
     [
      [
       "\ud55c",
       9334
      ]
     ]
    ]
   ],
   [
    {
     "subject": 27999,
     "part": "1 of 2"
    },
    {
     "subject": 3,
     "part": "2 of 2"
    }
   ],
   false
  ]
 ],
 "scorecards": [
  [
   "plan",
   [
    {
     "answers": {
      "correctness": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "spec_completion": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "complexity": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "slop": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "concurrency": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "performance": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "design": {
       "type": "score",
       "probabilities": {
        "0": 0.35,
        "1": 0.05,
        "2": 0.6
       }
      }
     },
     "model": "jev-1.14.0"
    }
   ],
   true,
   "- design: concrete concern (P(defect)=0.35) It works within the structure but leaks an internal detail, duplicates an existing mechanism, or names something misleadingly.\nJudged by jev-1.14.0."
  ],
  [
   "write",
   [
    {
     "answers": {
      "is_executable_code": {
       "type": "noul",
       "noul": 0.9
      },
      "touches_shared_state": {
       "type": "noul",
       "noul": 0.9
      },
      "has_placeholder": {
       "type": "noul",
       "noul": 0
      },
      "correctness": {
       "type": "score",
       "probabilities": {
        "0": 0.8,
        "1": 0.1,
        "2": 0.1
       }
      },
      "spec_completion": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "complexity": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "slop": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "concurrency": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "performance": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "design": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      }
     },
     "model": "jev-1.14.0"
    },
    {
     "answers": {
      "is_executable_code": {
       "type": "noul",
       "noul": 0.9
      },
      "touches_shared_state": {
       "type": "noul",
       "noul": 0.9
      },
      "has_placeholder": {
       "type": "noul",
       "noul": 0
      },
      "correctness": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "spec_completion": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "complexity": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "slop": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "concurrency": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "performance": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "design": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      }
     },
     "model": "jev-1.14.0"
    }
   ],
   false,
   "- correctness: material defect (P(defect)=0.80) It contains a defect that produces a wrong result, a crash, data loss, or a security hole on a realistic input, or it hides a failure behind a swallowed error or a silent fallback. (part 1 of 2)\nCompleteness was not judged: the subject was split into 2 parts.\nJudged by jev-1.14.0."
  ],
  [
   "stop",
   [
    {
     "answers": {
      "correctness": {
       "type": "score",
       "probabilities": {
        "0": 0.9,
        "1": 0.05,
        "2": 0.05
       }
      },
      "spec_completion": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "complexity": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "slop": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "concurrency": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "performance": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "design": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      }
     },
     "model": "m1"
    },
    {
     "cause": "judge request failed: HTTP 400"
    }
   ],
   false,
   "- correctness: material defect (P(defect)=0.90) It contains a defect that produces a wrong result, a crash, data loss, or a security hole on a realistic input, or it hides a failure behind a swallowed error or a silent fallback. (part 1 of 2)\nCompleteness was not judged: the subject was split into 2 parts.\nParts not judged: 1 of 2 (judge request failed: HTTP 400).\nJudged by m1."
  ],
  [
   "plan",
   [
    {
     "answers": {
      "correctness": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "spec_completion": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "complexity": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "slop": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "concurrency": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "performance": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "design": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      }
     },
     "model": "jev-1.14.0"
    }
   ],
   false,
   "No dimension shows a material defect (highest P(defect)=0.05).\nCompleteness was not judged: the request does not fit in one part with the subject.\nJudged by jev-1.14.0."
  ],
  [
   "write",
   [
    {
     "answers": {
      "is_executable_code": {
       "type": "noul",
       "noul": 0.9
      },
      "touches_shared_state": {
       "type": "noul",
       "noul": 0.9
      },
      "has_placeholder": {
       "type": "noul",
       "noul": 0
      },
      "correctness": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "spec_completion": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "complexity": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "slop": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "concurrency": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "performance": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "design": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      }
     },
     "model": "m1"
    },
    {
     "answers": {
      "is_executable_code": {
       "type": "noul",
       "noul": 0.9
      },
      "touches_shared_state": {
       "type": "noul",
       "noul": 0.9
      },
      "has_placeholder": {
       "type": "noul",
       "noul": 0
      },
      "correctness": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "spec_completion": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "complexity": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "slop": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "concurrency": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "performance": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "design": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      }
     },
     "model": "m2"
    }
   ],
   false,
   "No dimension shows a material defect (highest P(defect)=0.05).\nCompleteness was not judged: the subject was split into 2 parts.\nJudged by m1, m2."
  ],
  [
   "write",
   [
    {
     "answers": {
      "is_executable_code": {
       "type": "noul",
       "noul": 0.9
      },
      "touches_shared_state": {
       "type": "noul",
       "noul": 0.9
      },
      "has_placeholder": {
       "type": "noul",
       "noul": 0
      },
      "correctness": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "spec_completion": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "complexity": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "slop": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "concurrency": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "performance": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "design": {
       "type": "score",
       "probabilities": {
        "0": 0.625,
        "1": 0.2,
        "2": 0.175
       }
      }
     },
     "model": "jev-1.14.0"
    },
    {
     "answers": {
      "is_executable_code": {
       "type": "noul",
       "noul": 0.9
      },
      "touches_shared_state": {
       "type": "noul",
       "noul": 0.9
      },
      "has_placeholder": {
       "type": "noul",
       "noul": 0
      },
      "correctness": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "spec_completion": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "complexity": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "slop": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "concurrency": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "performance": {
       "type": "score",
       "probabilities": {
        "0": 0.05,
        "1": 0.05,
        "2": 0.9
       }
      },
      "design": {
       "type": "score",
       "probabilities": {
        "0": 0.5,
        "1": 0.25,
        "2": 0.25
       }
      }
     },
     "model": "m2"
    },
    {
     "cause": "judge request timed out"
    }
   ],
   false,
   "- design: material defect (P(defect)=0.62) It puts a responsibility in the wrong place, breaks an existing interface contract, couples parts that change for different reasons, or patches around a broken structure instead of fixing it. (part 1 of 3)\nCompleteness was not judged: the subject was split into 3 parts.\nParts not judged: 1 of 3 (judge request timed out).\nJudged by jev-1.14.0, m2."
  ]
 ]
}
