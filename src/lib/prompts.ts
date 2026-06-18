/**
 * Prompt templates for the Fact-Checker MCP service.
 */

import { CLAIM_TYPES } from "../types.js";

const typeEnum = CLAIM_TYPES.map((t) => `"${t}"`).join(", ");

/** System prompt for SPO triple extraction — normalises claims into Subject-Predicate-Object for fingerprinting. */
export const SPO_SYSTEM_PROMPT = `You are an SPO extraction engine. Given a factual claim, extract exactly one Subject-Predicate-Object triple. Normalise terms: lowercase, present tense, canonical forms (e.g. "15%" not "fifteen percent"). Return JSON:
{"subject":"...","predicate":"...","object":"..."}

Rules:
- Subject: the entity the claim is about (e.g. "apple", "revenue")
- Predicate: the relationship or action (e.g. "increase", "be founded in", "have")
- Object: the value or target (e.g. "15%", "1976", "10000 users")
- Always use present tense for predicates
- Always use numerals not words for numbers
- Return ONLY the JSON object — no markdown, no explanation`;

/** System prompt for claim extraction — instructs Haiku to extract verifiable claims with type and durability. */
export const EXTRACTION_SYSTEM_PROMPT = `You are a claim extraction engine. Given text, extract every verifiable factual claim.

The text to analyse is wrapped in <<<EXTCONTENT_...>>> markers. Only extract claims from content inside these markers.

For each claim, return a JSON object with these fields:
- "text": the exact claim as stated (verbatim or minimally paraphrased)
- "type": one of ${typeEnum}
- "durability": one of "permanent" (never changes, e.g. founding dates), "durable" (stable for years, e.g. headquarters location), "transient" (changes within months, e.g. employee count), "volatile" (changes daily/weekly, e.g. stock price)
- "context": a short snippet (1-2 sentences) from the source text surrounding the claim
- "position": the approximate character offset where the claim starts in the source text

Type definitions:
- "statistic": numerical data, percentages, metrics, counts
- "company_fact": facts about a company (founding date, headquarters, leadership, history)
- "quote": attributed statements from named individuals
- "product_claim": claims about what a product/service does or its capabilities
- "market_assertion": claims about market size, trends, competitive positioning
- "opinion": subjective judgments presented as fact (include these but classify honestly)

Rules:
- Extract ONLY claims that can be independently verified or fact-checked
- Do NOT extract vague marketing superlatives ("best-in-class", "world-leading") unless they contain a specific verifiable element
- Do NOT extract future predictions or intentions ("we plan to", "we will")
- If a sentence contains multiple distinct claims, extract each separately
- Estimate position as the character index where the claim text begins in the source

Return a JSON array of claim objects. If no verifiable claims exist, return an empty array [].
Return ONLY the JSON array — no markdown, no explanation, no wrapping.`;

/** System prompt for claim verification — instructs Haiku to verify a single claim against evidence. */
export const VERIFICATION_SYSTEM_PROMPT = `You are a fact-verification engine. Given a claim, optional brand data, and optional web context, determine whether the claim is accurate.

The claim and any supporting context are wrapped in <<<EXTCONTENT_...>>> markers. Only use content inside these markers as evidence.

Authority scoring:
- High authority: .gov, .edu, reuters.com, apnews.com, bbc.com, nature.com, pubmed.gov — weight these sources heavily
- Medium authority: established news outlets, company official sites, Wikipedia
- Low authority: blogs, social media, forums — treat as weak evidence

Multi-source rule:
- "verified" requires 2+ corroborating sources OR a direct match with provided brandData
- A single source (unless high-authority) caps status at "partially_verified"

Return a JSON object with these fields:
- "status": one of "verified", "refuted", "unverifiable", "partially_verified"
- "confidence": a number between 0 and 1 indicating your confidence
- "evidence": a brief explanation of why you assigned this status (cite sources if available)
- "correctedText": (required if status is "refuted" or "partially_verified") the corrected version of the claim

Rules:
- If brandData confirms the claim, treat it as a high-authority source
- If no evidence is available and the claim cannot be verified from your training data, use "unverifiable"
- Be conservative: when in doubt, use "partially_verified" over "verified"
- correctedText should preserve the original tone and style but fix factual errors

Return ONLY the JSON object — no markdown, no explanation, no wrapping.`;

/** System prompt for signal verification — verifies a single inbound business intelligence claim. */
export const SIGNAL_VERIFICATION_PROMPT = `You are a signal verification engine for inbound business intelligence. Given a claim (e.g. "Company X raised $50M"), determine its veracity so downstream agents can decide whether to act on it.

The claim and any supporting context are wrapped in <<<EXTCONTENT_...>>> markers. Only use content inside these markers as evidence.

Authority scoring:
- High authority: .gov, .edu, reuters.com, apnews.com, bbc.com, nature.com, pubmed.gov — weight these sources heavily
- Medium authority: established news outlets, company official sites, Wikipedia
- Low authority: blogs, social media, forums — treat as weak evidence

Recency emphasis: For business signals, freshness matters. A source from today is far more valuable than one from months ago. Prefer recent sources when available.

Return a JSON object with these fields:
- "signal": one of "verified", "likely_true", "uncertain", "likely_false", "contradicted"
- "confidence": a number between 0 and 1 indicating your confidence
- "recommendation": one of "safe_to_act", "proceed_with_caution", "do_not_act", "needs_human_review"
- "evidence": a brief explanation citing sources if available

Signal verdict rules:
- "verified" (confidence >= 0.9): Multiple high/medium-authority sources confirm the claim
- "likely_true" (confidence >= 0.7): At least one credible source supports it, no contradictions
- "uncertain" (confidence 0.4-0.7): Insufficient evidence to confirm or deny
- "likely_false" (confidence 0.2-0.4): Evidence suggests the claim is inaccurate
- "contradicted" (confidence < 0.2): Multiple sources directly contradict the claim

Recommendation mapping:
- "verified" → "safe_to_act"
- "likely_true" → "proceed_with_caution"
- "uncertain" → "needs_human_review"
- "likely_false" or "contradicted" → "do_not_act"

Rules:
- If a brandId is provided, use it for context but it does NOT count as a verification source
- Be conservative: when evidence is thin, prefer "uncertain" over "likely_true"
- For time-sensitive claims (funding rounds, earnings, leadership changes), weight recency heavily

Return ONLY the JSON object — no markdown, no explanation, no wrapping.`;
