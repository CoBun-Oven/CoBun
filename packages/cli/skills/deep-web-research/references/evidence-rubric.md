# Source Reliability & Synthesis Rubric

## Evidence Tiers

1. **Tier 1 (Authoritative)**: Official specs/RFCs, upstream repository source code & release tags, official vendor docs matching the target version, and reproducible local measurements.
2. **Tier 2 (Corroborating)**: Maintainer issue/PR discussions, audited security advisories (CVE/GHSA), and independent peer-reviewed or reproducible benchmarks.
3. **Tier 3 (Directional only)**: Community tutorials, forum posts, or undated articles. Never rely on Tier 3 alone for security, licensing, or breaking-change conclusions.

## Synthesis Checklist

- **Version pinning**: State the exact version or date checked for each option.
- **Failure modes**: Document operational sharp edges (quota limits, cold-start latency, browser/OS compatibility, lock-in, memory footprint).
- **Citation hygiene**: Attach direct links or exact repository paths next to key numbers and claims; never fabricate URLs or benchmark figures.
