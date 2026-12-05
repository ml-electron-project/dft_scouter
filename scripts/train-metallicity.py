"""Train the bundled composition classifier. Run with the Matbench v0.1 gzip path."""
import argparse
import gzip
import hashlib
import json
import re
from collections import Counter
from pathlib import Path

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import GroupShuffleSplit

ROOT = Path(__file__).resolve().parents[1]
SHA256 = "8f2a4f9bacdcbc5c2c73615629ee7986f09d39bed40ba7db52b61b2889730887"
NUMBER = r"\d+(?:\.\d+)?"

def composition(formula):
    tokens = re.findall(r"[A-Z][a-z]?|[()]|" + NUMBER, formula)
    assert "".join(tokens) == formula
    stack = [Counter()]
    i = 0
    while i < len(tokens):
        token = tokens[i]
        i += 1
        if token == "(":
            stack.append(Counter())
            continue
        if token == ")":
            group = stack.pop()
        else:
            assert re.fullmatch("[A-Z][a-z]?", token)
            group = {token: 1}
        factor = 1
        if i < len(tokens) and re.fullmatch(NUMBER, tokens[i]):
            factor = float(tokens[i])
            i += 1
        stack[-1].update({e: n * factor for e, n in group.items()})
    assert len(stack) == 1
    return stack[0]

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dataset", type=Path)
    path = parser.parse_args().dataset
    assert hashlib.sha256(path.read_bytes()).hexdigest() == SHA256
    data = json.loads(gzip.decompress(path.read_bytes()))["data"]
    counts = [composition(formula) for formula, _ in data]
    labels = np.array([int(label) for _, label in data])
    groups = ["-".join(sorted(c)) for c in counts]
    train, test = next(GroupShuffleSplit(n_splits=1, test_size=.2, random_state=42).split(counts, labels, groups))
    occurrence = Counter(e for i in train for e in counts[i])
    symbols = sorted(occurrence)
    def features(c):
        total = sum(c.values())
        return [float(e in c) for e in symbols] + [c.get(e, 0) / total for e in symbols]
    x = np.array([features(c) for c in counts])
    model = LogisticRegression(C=2, max_iter=1000, random_state=42).fit(x[train], labels[train])
    score = model.predict_proba(x[test])[:,1]
    def uses_model(c):
        salt = (len(c) == 2 and len(set(c.values())) == 1 and
                bool(c.keys() & {"Li","Na","K","Rb","Cs"}) and bool(c.keys() & {"F","Cl","Br","I"}))
        return len(c) >= 2 and not salt and not {"C","H"}.issubset(c) and all(occurrence[e]>=10 for e in c)
    eligible = np.array([uses_model(counts[i]) for i in test])
    answered = eligible & ((score >= .85) | (score <= .15))
    correct = (score >= .5) == labels[test]
    print(f"Training {len(train)}, held out {len(test)}, answered {answered.sum()}, correct {(correct & answered).sum()}")
    for metal in (False,True):
        chosen = answered & ((score >= .5) == metal)
        print("metal" if metal else "nonmetal", chosen.sum(), (correct & chosen).sum())
    weights = model.coef_[0]
    artifact = {
        "intercept": round(model.intercept_[0], 10),
        "elements": {e: [round(weights[i], 10), round(weights[i+len(symbols)], 10)] for i,e in enumerate(symbols) if occurrence[e]>=10},
        "lower": .15, "upper": .85,
    }
    (ROOT / "src/data/metallicity.json").write_text(json.dumps(artifact, indent=2)+"\n")

if __name__ == "__main__":
    main()
