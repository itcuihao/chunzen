import { createHash } from 'node:crypto';
import { CloudError, CloudService, cloudErrorMessage, retrieveChunks, type FigureAnalysis, type PageBlock } from '../services/cloudService';
import type { ConfigService } from '../services/configService';
import type { DocumentSession, DocumentSessionStore } from '../services/documentSessionStore';
import { SECRET_KEYS, secretStore } from '../services/secretStore';
import { TopicTrackerService } from '../services/topicTrackerService';
import { track } from '../telemetry';
import { customFetch } from '../utils/fetch';
import type { CloudAnswer, CloudPaper, CloudSettingsRequest, CloudState, CloudTaskRequest, ExtToPanelMessage } from '../types/messages';
import { CloudInsightsCache, buildCloudCacheKey, type CacheStorage } from './cloudCache';

type ReadPages = (uri: string, id: number, scope: 'all' | 'custom', range?: string) => PromiseLike<boolean> | undefined;

function figureCacheKey(paperKey: string, lang: string, msg: Extract<CloudTaskRequest, { type: 'cloudFigureAnalyze' }>) {
  return buildCloudCacheKey(paperKey, 'figure_analyze', lang, `${msg.page ?? 0}|${msg.caption}`);
}

export class CloudCoordinator {
  private busy = false;
  private status?: CloudState['status'];
  private sequence = 0;
  private pending = new Map<number, { uri: string; finish: (blocks: PageBlock[]) => void }>();

  private readonly config: ConfigService;
  private readonly sessions: DocumentSessionStore;
  private readonly post: (msg: ExtToPanelMessage) => void;
  private readonly readPages: ReadPages;
  private readonly target: () => string;
  private readonly cache: CloudInsightsCache;

  constructor(config: ConfigService, sessions: DocumentSessionStore, post: (msg: ExtToPanelMessage) => void,
    readPages: ReadPages, target: () => string, cacheStorage?: CacheStorage) {
    this.config = config;
    this.sessions = sessions;
    this.post = post;
    this.readPages = readPages;
    this.target = target;
    this.cache = new CloudInsightsCache(cacheStorage);
  }

  private client() {
    return new CloudService(this.config.getCloudBaseUrl(), customFetch as unknown as typeof fetch, this.config.getResolvedUiLanguage());
  }

  private get key() { return secretStore.getCached(SECRET_KEYS.CLOUD_KEY); }
  private get en() { return this.config.getResolvedUiLanguage() === 'en'; }

  private message(error: unknown) {
    return error instanceof CloudError ? error.message : cloudErrorMessage(0, '', this.config.getResolvedUiLanguage());
  }

  sync(error?: string) {
    const enabled = this.config.cloudEnabled();
    const hasKey = this.config.hasCloudKey();
    if (!enabled || !hasKey) this.status = undefined;
    this.post({ type: 'cloudState', enabled, hasKey, status: this.status, loading: this.busy, error });
  }

  async settings(msg: CloudSettingsRequest) {
    if (this.busy) return this.sync();
    this.busy = true;
    this.sync();
    let error: string | undefined;
    try {
      if (msg.type === 'cloudClearKey') {
        await this.config.setCloudEnabled(false);
        await secretStore.delete(SECRET_KEYS.CLOUD_KEY);
      } else if (msg.type === 'cloudSetEnabled') {
        await this.config.setCloudEnabled(msg.enabled && !!this.key);
      } else if (msg.type === 'cloudSaveKey' || msg.type === 'cloudRedeemOrder') {
        if (!secretStore.isInitialized()) throw new CloudError(this.en ? 'Secure storage unavailable.' : '暂时无法安全保存订阅码。');
        if (msg.type === 'cloudSaveKey') {
          const key = msg.key.trim();
          if (!/^cz_live_\S+$/.test(key)) throw new CloudError(cloudErrorMessage(401, '', this.config.getResolvedUiLanguage()));
          await secretStore.set(SECRET_KEYS.CLOUD_KEY, key);
        } else {
          if (msg.renew && !this.key) throw new CloudError(cloudErrorMessage(401, '', this.config.getResolvedUiLanguage()));
          const result = await this.client().redeemOrder(msg.orderNo, msg.renew ? this.key : undefined);
          if (result.key) await secretStore.set(SECRET_KEYS.CLOUD_KEY, result.key);
        }
        track('cloud_key_saved');
        await this.config.setCloudEnabled(true);
      }
      this.status = undefined;
      if (this.config.cloudEnabled() && this.key) {
        const { active, expired, exhausted, remaining_percent, activated_at, expires_at } = await this.client().getStatus(this.key);
        this.status = { active, expired, exhausted, remaining_percent, activated_at, expires_at };
      }
    } catch (err) {
      error = this.message(err);
    } finally {
      this.busy = false;
      this.sync(error);
    }
  }

  // Export jobs use positive IDs. Keep background reading independent of export state.
  pagesReceived(uri: string, id: number, blocks: PageBlock[]) {
    const job = this.pending.get(id);
    if (job?.uri === uri) job.finish(blocks);
  }

  private pages(uri: string, session: DocumentSession, page?: number): Promise<PageBlock[]> {
    const id = --this.sequence;
    return new Promise(resolve => {
      const finish = (blocks: PageBlock[]) => {
        clearTimeout(timer);
        this.pending.delete(id);
        const last = session.lastPageText;
        resolve(blocks.length || !last || (page && last.pageNumber !== page) ? blocks :
          last.paragraphs.map(p => ({ text: p.text, page: last.pageNumber })));
      };
      const timer = setTimeout(() => finish([]), 30000);
      this.pending.set(id, { uri, finish });
      Promise.resolve().then(() => this.readPages(uri, id, page ? 'custom' : 'all', page?.toString()))
        .then(sent => { if (!sent) finish([]); }, () => finish([]));
    });
  }

  async task(msg: CloudTaskRequest) {
    const { pdfUri, requestId } = msg;
    const context = { pdfUri, requestId };
    const session = this.sessions.get(pdfUri);
    const lang = this.target();
    if (msg.type === 'cloudFigureAnalyze' && msg.cacheOnly === true) {
      if (!session || !this.sessions.isActive(pdfUri)) return;
      const cacheKey = figureCacheKey(session.fingerprint || pdfUri, lang, msg);
      const hit = this.cache.get<FigureAnalysis>(cacheKey);
      this.post(hit
        ? { ...context, type: 'cloudFigureAnalyzeResult', result: hit, cached: true }
        : { ...context, type: 'cloudFigureAnalyzeResult', cached: false });
      return;
    }
    const key = this.key;
    const check = () => {
      if (!key || key !== this.key || !this.config.cloudEnabled() ||
          this.sessions.get(pdfUri) !== session || !this.sessions.isActive(pdfUri) || this.target() !== lang) {
        throw new CloudError(this.en ? 'Check the active paper and cloud settings.' : '请检查当前论文和云端设置。');
      }
    };
    try {
      if (!session) throw new CloudError(this.en ? 'Open a paper first.' : '请先打开论文。');
      check();
      const client = this.client();
      if (msg.type === 'cloudPaperQA') {
        const paperKey = session.fingerprint || pdfUri;
        const local = msg.localContext;
        const page = local?.pageNumber ?? session.lastPageText?.pageNumber;
        const selected = local?.selectedText?.trim();
        // Cache details are truncated, so distinguish even passages with long shared prefixes.
        const detail = local ? 'ctx-' + createHash('sha256')
          .update(JSON.stringify([page, selected, msg.question])).digest('hex') : msg.question;
        const cacheKey = buildCloudCacheKey(paperKey, 'paper_qa', lang, detail);
        if (!msg.forceRefresh) {
          const hit = this.cache.get<CloudAnswer>(cacheKey);
          if (hit) {
            this.post({ ...context, type: 'cloudPaperQAResult', result: hit, cached: true });
            return;
          }
        }
        const query = selected ? `${msg.question} ${selected}` : msg.question;
        const ranked = retrieveChunks(query, await this.pages(pdfUri, session));
        const chunks: typeof ranked = [];
        const seen = new Set<string>();
        const usedIds = new Set(ranked.map(chunk => chunk.id));
        let remaining = 12000;
        if (page && Number.isInteger(page) && page > 0 && page <= 99999) {
          let index = 0;
          for (const paragraph of local?.surroundingParagraphs ?? []) {
            const text = paragraph.trim().slice(0, 1000).trimEnd();
            if (!text || seen.has(text)) continue;
            seen.add(text);
            while (usedIds.has(`p${page}-b${index}`)) index++;
            chunks.push({ id: `p${page}-b${index++}`, text });
            remaining -= text.length;
            if (chunks.length === 4) break;
          }
        }
        for (const chunk of ranked) {
          const text = chunk.text.trim();
          if (!text || seen.has(text) || chunk.text.length > remaining) continue;
          seen.add(text);
          chunks.push(chunk);
          remaining -= chunk.text.length;
          if (chunks.length === 12) break;
        }
        if (!chunks.length) throw new CloudError(this.en ? 'No readable text yet. Try again later.' : '暂未读到论文正文，请稍后重试。');
        check();
        track('feature_use', { feature: 'paper_qa' });
        const { answer, evidence_ids, insufficient_evidence } = await client.paperQA(key, lang, msg.question, chunks);
        const evidence = evidence_ids.flatMap(id => {
          const block = chunks.find(c => c.id === id);
          return block ? [{ id, page: Number(id.slice(1, id.indexOf('-'))), snippet: block.text.slice(0, 240) }] : [];
        });
        check();
        const result: CloudAnswer = { answer, evidence, insufficient_evidence };
        this.cache.set(cacheKey, result);
        this.post({ ...context, type: 'cloudPaperQAResult', result, cached: false });
      } else if (msg.type === 'cloudFigureAnalyze') {
        const paperKey = session.fingerprint || pdfUri;
        const cacheKey = figureCacheKey(paperKey, lang, msg);
        if (!msg.forceRefresh && !msg.image) {
          const hit = this.cache.get<FigureAnalysis>(cacheKey);
          if (hit) {
            this.post({ ...context, type: 'cloudFigureAnalyzeResult', result: hit, cached: true });
            return;
          }
        }
        const candidates = msg.refs?.slice() ?? [];
        if (msg.page && !candidates.length) {
          const caption = session.triageCaptions.find(c => c.pageNumber === msg.page && c.text === msg.caption);
          if (caption) {
            const blocks = await this.pages(pdfUri, session, msg.page);
            for (const { text } of blocks) {
              if (text.includes(caption.label) && text !== caption.text) candidates.push(text);
            }
          }
        }
        const refs: string[] = [];
        let total = 0;
        for (const candidate of candidates) {
          const ref = candidate.trim().slice(0, 1000).trimEnd();
          if (!ref) continue;
          if (total + ref.length > 6000) break;
          refs.push(ref);
          total += ref.length;
          if (refs.length === 8) break;
        }
        check();
        track('feature_use', { feature: 'figure_analyze' });
        const result = await client.figureAnalyze(key, lang, {
          caption: msg.caption.slice(0, 2000).trim(), refs, image: msg.image
        });
        check();
        if (!msg.image) this.cache.set(cacheKey, result);
        this.post({ ...context, type: 'cloudFigureAnalyzeResult', result, cached: false });
      } else {
        const paperKey = session.fingerprint || pdfUri;
        const cacheKey = buildCloudCacheKey(paperKey, 'related_recommend', lang, 'classic-v2');
        if (!msg.forceRefresh) {
          const hit = this.cache.get<CloudPaper[]>(cacheKey);
          if (hit) {
            this.post({ ...context, type: 'cloudRelatedRecommendResult', result: hit, cached: true });
            return;
          }
        }
        const paper = session.lastCitationState?.paper;
        let title = paper?.title || session.citationQuery?.title;
        let abstract = paper?.abstract || session.triageSkimSource?.abstract;
        if (!title || !abstract) {
          const first = (await this.pages(pdfUri, session, 1)).map(b => b.text.trim()).filter(Boolean);
          title ||= first.find(t => t.length > 10);
          abstract ||= first.filter(t => t !== title).join(' ');
        }
        if (!title || !abstract) throw new CloudError(this.en ? 'Waiting for the title and abstract.' : '暂未读到标题和摘要，请稍后重试。');
        check();
        const current = { title: title.slice(0, 400), abstract: abstract.slice(0, 3000) };
        const query = (session.lastPaperKeywords.slice(0, 3).join(' ') || title).slice(0, 180);
        const tracker = new TopicTrackerService({ ...this.config.getAcademicDataConfig(), limitPerSource: 16 });
        const currentTitle = title.trim().toLowerCase();
        const currentDoi = (paper?.doi ?? session.citationQuery?.doi)?.toLowerCase();
        const search = async (sort: 'cited' | 'relevance') => {
          const { papers } = await tracker.search(query, sort, { sources: ['openalex'] });
          check();
          return papers
            .filter(p => p.url && p.title.trim().toLowerCase() !== currentTitle &&
              (!p.doi || p.doi.toLowerCase() !== currentDoi))
            .sort((a, b) => (b.citedByCount ?? -1) - (a.citedByCount ?? -1))
            .slice(0, 12);
        };
        let choices = await search('cited');
        if (!choices.length) choices = await search('relevance');
        if (!choices.length) throw new CloudError(this.en ? 'No related papers found yet.' : '暂未找到相关论文，请稍后重试。');
        const candidates = choices.map((p, i) => ({
          id: 'c' + i, title: p.title.slice(0, 400), abstract: p.abstract?.slice(0, 1400),
          venue: p.venue?.slice(0, 200), year: p.year && p.year >= 1900 && p.year <= 2100 ? p.year : undefined,
          citations: typeof p.citedByCount === 'number' && p.citedByCount >= 0 ? Math.trunc(p.citedByCount) : undefined
        }));
        check();
        track('feature_use', { feature: 'related_recommend' });
        const { recommendations } = await client.relatedRecommend(key, lang, current, candidates);
        const result = recommendations.flatMap(item => {
          const p = choices[candidates.findIndex(c => c.id === item.id)];
          return p?.url ? [{
            ...item, title: p.title, year: p.year, venue: p.venue, url: p.url, doi: p.doi,
            citations: typeof p.citedByCount === 'number' ? Math.trunc(p.citedByCount) : undefined
          }] : [];
        }).slice(0, 5);
        check();
        this.cache.set(cacheKey, result);
        this.post({ ...context, type: 'cloudRelatedRecommendResult', result, cached: false });
      }
    } catch (err) {
      this.post({ ...context, type: `${msg.type}Result`, error: this.message(err) });
    }
  }
}
