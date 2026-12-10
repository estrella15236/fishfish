# 阶段二 覆盖率候选（自动生成）

固定分母：official FishVIS individuals with one-to-one match + correct species + valid grams / 13

| 候选 | 正确重量对象 | 错种计重 | 状态 |
|---|---|---|---|
| phase1-selected | 7/13 | 0 | selected |
| cod-threshold-0.99 | 6/13 | 0 | candidate |
| cod-threshold-0.9 | 7/13 | 0 | candidate |
| cod-threshold-0.75 | 7/13 | 0 | candidate |
| cod-threshold-0.6 | 7/13 | 1 | rejected_wrong_species_weight |
| cod-threshold-0.348476 | 7/13 | 1 | rejected_wrong_species_weight |
| two-frame-object-31 | — | — | blocked |
| long-30s-extension | — | — | blocked |
| local-visible-length | — | — | blocked |

## 阻断原因

- **two-frame-object-31**: object 31 has 2 full-inside frames in the audit; both frames must be checked for clarity, visible head/tail and consistent scale before a 2-frame rule can be scored.
- **long-30s-extension**: 30 s candidate produced 12 valid weights on 19 observed entities, but the extended window contains additional individuals and has no audited per-object mapping; scoring against 13 would change the denominator.
- **local-visible-length**: no independent truncated-individual length truth; synthetic truncation cannot establish the validity range.

## Killifish 对照

- globalMean: MAPE 12.89%（n=17）
- globalMedian: MAPE 12.27%（n=17）
- foldMean: MAPE 12.76%（n=17）
- foldMedian: MAPE 12.45%（n=17）
- 发布 JSON 12.62%；fold 重算 12.76%

## 结论

keep phase1-selected 7/13: no executable candidate adds a correct object without a wrong-species weight; 0.6 and 0.348 accept the Haddock E6 as cod. The next gains require the 31 two-frame check or an audited extended-window mapping.