# SSSP 1.3.0 PBE metadata

Gianluca Prandini, Antimo Marrazzo, Ivano E. Castelli, Nicolas Mounet, Elsa Passaro, Jusong Yu and Nicola Marzari, [A Standard Solid State Pseudopotentials (SSSP) library optimized for precision and efficiency](https://archive.materialscloud.org/records/rcyfm-68h65), Materials Cloud Archive. The metadata are distributed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

The following JSON files are unmodified copies of the official tables. Filenames were shortened locally. Cutoffs are in Ry.

| Local file | Original filename | Archive MD5 |
|---|---|---|
| efficiency.json | SSSP_1.3.0_PBE_efficiency.json | 3153c4b20fc90a44fba0236627525644 |
| precision.json | SSSP_1.3.0_PBE_precision.json | 1692c5c9ce89e1c7c783f8f0eee0cbfa |

Only metadata are bundled. Individual UPF files are distributed by their respective authors under their original licenses. The app adds descriptive type labels and selects the largest cutoff in each column independently.

## Electronic character model

`metallicity.json` contains fitted coefficients, not the training records. The input is elemental presence and atomic fraction for an inorganic bulk composition. The score from logistic regression is a screening score. It does not encode crystal geometry, magnetic order, pressure, temperature or a band gap.

Data: [Matbench v0.1, matbench_expt_is_metal](https://ml.materialsproject.org/projects/matbench_expt_is_metal.json.gz), derived from experimental labels compiled by Zhuo et al. Benchmark reference: [Dunn et al., npj Computational Materials 6, 138 (2020)](https://doi.org/10.1038/s41524-020-00406-3).

To reproduce, download the linked gzip and run `python3 scripts/train-metallicity.py PATH_TO_GZIP` with NumPy and scikit-learn 1.5.0. The script verifies the input hash. Its deterministic split groups compositions by their complete set of elements. It fits on 3,944 labels and holds out 977 labels from separate chemical systems. Of the 977, the shipped statistical model returns a class for 627 and agrees with 602 of those labels (96.0% agreement, 64.2% coverage). This is an internal split, not an official Matbench leaderboard result. Reference-structure matches and the independent 1:1 alkali-halide rule are outside this score. The evaluation cannot resolve polymorphs or test the separate geometry-based guards.
