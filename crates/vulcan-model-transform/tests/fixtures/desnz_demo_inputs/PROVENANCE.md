# DESNZ HEM:EPC demo inputs

DESNZ's HEM:EPC demo inputs, copied unchanged on 2 December 2026 from two public HEM:EPC
reference repositories. Each folder keeps its upstream licence (`LICENCE.txt`, MIT, Crown
Copyright). This file is ours.

| Folder here | Upstream repository and folder | Commit |
| --- | --- | --- |
| `orchestrator/epc/`, `orchestrator/hemie/` | [HEM EPC Orchestrator](https://dev.azure.com/Sustenic/Home%20Energy%20Model%20Reference/_git/Home%20Energy%20Model%20EPC%20Orchestrator?path=/test/demo_files/orchestrator), `test/demo_files/orchestrator/` | `740f9bb677999f70c24ed1fdeb7adbfc0f2face8` |
| `hemie_archetypes/` | [Energy Performance Certificate wrapper](https://dev.azure.com/Sustenic/Home%20Energy%20Model%20Reference/_git/Energy%20Performance%20Certificate%20wrapper?path=/epc-wrapper/test/hemie_archetypes), `epc-wrapper/test/hemie_archetypes/` (`demo_files/`, `expected_results/`), wrapper version 0.13.1 | `da588f37a15a4251aec4f84cf284281186594801` |

- `orchestrator/epc/`: new-build inputs to the Orchestrator (`IsExistingBuilding` false).
- `orchestrator/hemie/`: existing-building inputs to the Orchestrator, in the HEMIE form.
- `hemie_archetypes/demo_files/`: the EPC wrapper's own test inputs (`test_hemie_archetypes.py`),
  which the wrapper takes after the Orchestrator's steps: they state product data (radiator `c`
  and `n`, MVHR efficiency, combi boiler test data) where an Orchestrator input names a product.
  `desnz_demo_fields.rs` does not count them.
- `hemie_archetypes/expected_results/`: the wrapper test's expected results, for
  `demo_hemie_input.json` only.

Orchestrator commit `5113359` changes only the ecodesign controller `product_id` in ten of the
`orchestrator/` files (200021 to 200301). No field is added or removed.

`desnz_demo_fields.rs` checks that the converter writes each field the `orchestrator/` inputs
set, or names why it does not.
