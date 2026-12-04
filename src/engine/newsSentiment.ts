import { SignalAction } from './types';

export interface NewsHeadlineItem {
  title: string;
  source: string;
  publishedAt: string;
  link: string;
  sentiment: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL';
  score: number; // -100 to +100
  matchedTerms: string[];
}

export interface NewsSentimentSummary {
  label: string;
  score: number; // -100 to +100
  verdict: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL';
  positiveCount: number;
  negativeCount: number;
  neutralCount: number;
  headlines: NewsHeadlineItem[];
  fetchedAt: string;
  source: 'LIVE_INTERNET_RSS' | 'UNAVAILABLE';
}

export interface MarketNewsPayload {
  symbol: string;
  nifty: NewsSentimentSummary;
  stock: NewsSentimentSummary;
}

const POSITIVE_WEIGHTS: Array<[RegExp, number, string]> = [
  [/\b(surge|surges|surged|soar|soars|soared|skyrocket|rally|rallies|rallied)\b/i, 26, 'rally/surge'],
  [/\b(record high|all-time high|52-week high|fresh high|breakout|outperform|outperforms)\b/i, 24, 'breakout/high'],
  [/\b(beats?|strong earnings|profit jumps?|profit rises?|profit up|revenue grows?|margin expansion|bumper)\b/i, 25, 'earnings beat'],
  [/\b(upgrade|upgrades|upgraded|buy rating|target raised|raises target|bullish|overweight|accumulate)\b/i, 24, 'upgrade/buy'],
  [/\b(order win|wins order|contract win|mega deal|expansion|acquisition|partnership|approval|nod|launch)\b/i, 18, 'order/growth'],
  [/\b(dividend|buyback|bonus issue|fii buying|inflows|rate cut|rbi boost|gdp beats?|robust|strong demand)\b/i, 20, 'positive catalyst'],
  [/\b(gains?|rises?|climbs?|rebounds?|recovers?|up \d|higher|green|positive)\b/i, 12, 'gains'],
];

const NEGATIVE_WEIGHTS: Array<[RegExp, number, string]> = [
  [/\b(crash|crashes|plunge|plunges|plunged|slump|slumps|tumble|tumbles|tank|tanks|selloff|sell-off)\b/i, -26, 'selloff/slump'],
  [/\b(downgrade|downgrades|downgraded|sell rating|target cut|cuts target|underperform|underweight|bearish)\b/i, -24, 'downgrade/sell'],
  [/\b(miss|misses|missed|profit falls?|profit drops?|profit plunges?|net loss|weak earnings|margin pressure)\b/i, -24, 'earnings miss'],
  [/\b(fraud|scam|default|insolvency|sebi penalty|sebi action|probe|raid|lawsuit|regulatory action|ban)\b/i, -28, 'regulatory/risk'],
  [/\b(fii selling|outflows|tariff|war|geopolitical|inflation spike|rate hike|recession|slowdown|headwinds)\b/i, -20, 'macro headwind'],
  [/\b(52-week low|fresh low|breakdown|falls?|drops?|slips?|declines?|down \d|lower|red|weak|concern|warns?)\b/i, -12, 'decline'],
];

function decodeXmlEntities(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function scoreFinancialHeadline(title: string): {
  score: number;
  sentiment: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL';
  matchedTerms: string[];
} {
  let raw = 0;
  const matched: string[] = [];

  for (const [pattern, weight, tag] of POSITIVE_WEIGHTS) {
    if (pattern.test(title)) {
      raw += weight;
      matched.push(`+${tag}`);
    }
  }
  for (const [pattern, weight, tag] of NEGATIVE_WEIGHTS) {
    if (pattern.test(title)) {
      raw += weight;
      matched.push(`-${tag}`);
    }
  }

  const clamped = Math.max(-100, Math.min(100, raw));
  const sentiment: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL' =
    clamped >= 12 ? 'POSITIVE' : clamped <= -12 ? 'NEGATIVE' : 'NEUTRAL';

  return {
    score: clamped,
    sentiment,
    matchedTerms: matched.slice(0, 3),
  };
}

/**
 * Safely parses Google News / Yahoo Finance RSS XML without eval or raw HTML injection.
 */
export function parseGoogleNewsRss(xml: string, maxItems = 8): NewsHeadlineItem[] {
  const items: NewsHeadlineItem[] = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;

  while ((match = itemRegex.exec(xml)) !== null && items.length < maxItems) {
    const block = match[1];
    const titleMatch = /<title>([\s\S]*?)<\/title>/i.exec(block);
    const linkMatch = /<link>([\s\S]*?)<\/link>/i.exec(block);
    const pubDateMatch = /<pubDate>([\s\S]*?)<\/pubDate>/i.exec(block);
    const sourceMatch = /<source[^>]*>([\s\S]*?)<\/source>/i.exec(block);

    const rawTitle = titleMatch ? decodeXmlEntities(titleMatch[1]) : '';
    if (!rawTitle) continue;

    // Google News appends " - Publisher" to title; split cleanly if source missing
    let cleanTitle = rawTitle;
    let source = sourceMatch ? decodeXmlEntities(sourceMatch[1]) : 'Market News';
    const dashIdx = rawTitle.lastIndexOf(' - ');
    if (dashIdx > 24 && rawTitle.length - dashIdx <= 42) {
      cleanTitle = rawTitle.slice(0, dashIdx).trim();
      if (!sourceMatch) {
        source = rawTitle.slice(dashIdx + 3).trim();
      }
    }

    const rawLink = linkMatch ? decodeXmlEntities(linkMatch[1]) : '';
    const safeLink = /^https?:\/\//i.test(rawLink) ? rawLink : '';
    const rawPubDate = pubDateMatch ? decodeXmlEntities(pubDateMatch[1]) : '';
    const parsedTime = rawPubDate ? new Date(rawPubDate) : null;
    const publishedAt =
      parsedTime && !Number.isNaN(parsedTime.getTime())
        ? parsedTime.toISOString()
        : new Date().toISOString();

    const scored = scoreFinancialHeadline(cleanTitle);
    items.push({
      title: cleanTitle,
      source,
      publishedAt,
      link: safeLink,
      sentiment: scored.sentiment,
      score: scored.score,
      matchedTerms: scored.matchedTerms,
    });
  }

  return items;
}

export function summarizeNewsSentiment(
  label: string,
  headlines: NewsHeadlineItem[],
  source: 'LIVE_INTERNET_RSS' | 'UNAVAILABLE'
): NewsSentimentSummary {
  const positiveCount = headlines.filter((h) => h.sentiment === 'POSITIVE').length;
  const negativeCount = headlines.filter((h) => h.sentiment === 'NEGATIVE').length;
  const neutralCount = headlines.length - positiveCount - negativeCount;

  // Recency-weighted average score (freshest headlines get higher weight)
  let weightedSum = 0;
  let weightTotal = 0;
  headlines.forEach((h, idx) => {
    const w = Math.max(0.4, 1 - idx * 0.08);
    weightedSum += h.score * w;
    weightTotal += w;
  });

  const avgScore = weightTotal > 0 ? Math.round(weightedSum / weightTotal) : 0;
  const verdict: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL' =
    avgScore >= 10 || (positiveCount >= negativeCount + 2 && avgScore > 0)
      ? 'POSITIVE'
      : avgScore <= -10 || (negativeCount >= positiveCount + 2 && avgScore < 0)
        ? 'NEGATIVE'
        : 'NEUTRAL';

  return {
    label,
    score: avgScore,
    verdict,
    positiveCount,
    negativeCount,
    neutralCount,
    headlines,
    fetchedAt: new Date().toISOString(),
    source,
  };
}

export function evaluateNewsTradeAlignment(
  action: SignalAction,
  niftyVerdict: NewsSentimentSummary['verdict'],
  stockVerdict: NewsSentimentSummary['verdict']
): { status: 'CONFIRMS' | 'MIXED' | 'WARNS'; label: string } {
  if (action === 'WATCH') {
    return {
      status: 'MIXED',
      label: `News tone: Nifty ${niftyVerdict}, Stock ${stockVerdict}`,
    };
  }

  const target = action === 'BUY' ? 'POSITIVE' : 'NEGATIVE';
  const opposite = action === 'BUY' ? 'NEGATIVE' : 'POSITIVE';

  if (stockVerdict === target && niftyVerdict !== opposite) {
    return {
      status: 'CONFIRMS',
      label: `Fresh news confirms ${action} (Stock ${stockVerdict}, Nifty ${niftyVerdict})`,
    };
  }
  if (stockVerdict === opposite || (niftyVerdict === opposite && stockVerdict !== target)) {
    return {
      status: 'WARNS',
      label: `News headwind vs ${action} (Stock ${stockVerdict}, Nifty ${niftyVerdict})`,
    };
  }
  return {
    status: 'MIXED',
    label: `Neutral/mixed news flow (Stock ${stockVerdict}, Nifty ${niftyVerdict})`,
  };
}
