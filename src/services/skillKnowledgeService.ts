import { SkillKnowledgeBase, ISkillKnowledgeBase } from '../models/SkillKnowledgeBase.js';

// Pre-seeded canonical synonym clusters for immediate zero-latency matching
const CANONICAL_SYNONYMS: Record<string, string[]> = {
  'kubernetes': ['k8s', 'kube', 'kubernetes cluster'],
  'generative ai': ['genai', 'gen ai', 'large language models', 'llms', 'llama', 'llama 3', 'gpt', 'llm-powered'],
  'machine learning': ['ml', 'predictive analytics', 'predictive modeling'],
  'deep learning': ['dl', 'cnn', 'convolutional neural networks', 'rnn', 'lstm', 'artificial neural networks'],
  'natural language processing': ['nlp', 'natural language processing (nlp)', 'tf-idf', 'text preprocessing'],
  'artificial intelligence': ['ai', 'ai & ml', 'ai/ml'],
  'react': ['react.js', 'reactjs'],
  'node.js': ['nodejs', 'node js', 'node'],
  'vue.js': ['vuejs', 'vue'],
  'angular': ['angular.js', 'angularjs'],
  'typescript': ['ts'],
  'javascript': ['js', 'es6', 'ecmascript'],
  'postgresql': ['postgres', 'psql'],
  'golang': ['go', 'go lang'],
  'amazon web services': ['aws'],
  'google cloud': ['gcp', 'google cloud platform'],
  'microsoft azure': ['azure'],
  'talent acquisition': ['ta', 'ta & people operations', 'recruitment', 'recruiting'],
  'recruitment process outsourcing': ['rpo'],
  'continuous integration': ['ci/cd', 'cicd', 'continuous integration and delivery'],
  'scikit-learn': ['sklearn'],
  'vector databases': ['faiss', 'chromadb', 'pinecone', 'qdrant', 'milvus'],
  'retrieval-augmented generation': ['rag', 'retrieval augmented generation'],
};

// In-memory alias dictionary for O(1) matching
const ALIAS_LOOKUP: Map<string, string> = new Map();

// Initialize alias lookup from built-in clusters
for (const [canonical, aliases] of Object.entries(CANONICAL_SYNONYMS)) {
  ALIAS_LOOKUP.set(canonical.toLowerCase(), canonical.toLowerCase());
  for (const alias of aliases) {
    ALIAS_LOOKUP.set(alias.toLowerCase(), canonical.toLowerCase());
  }
}

export class SkillKnowledgeService {
  /**
   * Normalize skill text for comparison (remove punctuation, extra spaces)
   */
  static normalize(skill: string): string {
    return (skill || '')
      .toLowerCase()
      .trim()
      .replace(/[\(\)\[\]\{\}]/g, '')
      .replace(/\s+/g, ' ');
  }

  /**
   * Check if two skill names are equivalent via:
   * 1. Exact match
   * 2. Normalized match
   * 3. Substring containment
   * 4. Learned Synonym & Alias Knowledge Base
   */
  static areSkillsEquivalent(skillA: string, skillB: string): boolean {
    if (!skillA || !skillB) return false;

    const normA = this.normalize(skillA);
    const normB = this.normalize(skillB);

    if (normA === normB) return true;

    // Direct substring checks (e.g. "React" inside "React.js" or "Spring Boot" inside "Spring Boot Microservices")
    if (normA.includes(normB) || normB.includes(normA)) return true;

    // Check alias graph
    const canonicalA = ALIAS_LOOKUP.get(normA);
    const canonicalB = ALIAS_LOOKUP.get(normB);

    if (canonicalA && canonicalB && canonicalA === canonicalB) {
      return true;
    }

    if (canonicalA && canonicalA === normB) return true;
    if (canonicalB && canonicalB === normA) return true;

    return false;
  }

  /**
   * Autonomous self-learning: Learn and register newly discovered skills
   * from resumes or job descriptions into the persistent database.
   */
  static async learnSkills(
    skills: Array<{ name: string; domain?: string; aliases?: string[] }>,
    source: 'resume_learning' | 'jd_learning' | 'ai_discovery' = 'resume_learning'
  ): Promise<void> {
    if (!skills || skills.length === 0) return;

    for (const item of skills) {
      const canonical = item.name.trim();
      const norm = this.normalize(canonical);
      if (norm.length < 2 || norm.length > 50) continue;

      // Register into in-memory lookup immediately
      if (!ALIAS_LOOKUP.has(norm)) {
        ALIAS_LOOKUP.set(norm, norm);
      }

      if (item.aliases) {
        for (const a of item.aliases) {
          const aNorm = this.normalize(a);
          ALIAS_LOOKUP.set(aNorm, norm);
        }
      }

      // Persist asynchronously in MongoDB (non-blocking)
      try {
        await SkillKnowledgeBase.findOneAndUpdate(
          { normalizedName: norm },
          {
            $setOnInsert: {
              canonicalName: canonical,
              domain: item.domain || 'tech',
              source,
              firstSeenAt: new Date(),
            },
            $addToSet: {
              aliases: { $each: (item.aliases || []).map((a) => this.normalize(a)) },
            },
            $inc: { frequency: 1 },
            $set: { lastSeenAt: new Date() },
          },
          { upsert: true, new: true }
        );
      } catch (err) {
        // Silently ignore duplicate key races
      }
    }
  }

  /**
   * Synchronize in-memory dictionary with persistent MongoDB knowledge base on startup
   */
  static async syncWithDatabase(): Promise<number> {
    try {
      const records = await SkillKnowledgeBase.find({}).lean();
      for (const rec of records) {
        const canonical = rec.normalizedName;
        ALIAS_LOOKUP.set(canonical, canonical);
        if (rec.aliases && Array.isArray(rec.aliases)) {
          for (const alias of rec.aliases) {
            ALIAS_LOOKUP.set(alias.toLowerCase(), canonical);
          }
        }
      }
      return records.length;
    } catch (err) {
      return 0;
    }
  }

  /**
   * Returns all known aliases/synonyms for a given skill
   */
  static getSynonyms(skillName: string): string[] {
    const norm = this.normalize(skillName);
    const canonical = ALIAS_LOOKUP.get(norm) || norm;
    const synonyms = [canonical];

    for (const [alias, root] of ALIAS_LOOKUP.entries()) {
      if (root === canonical && alias !== canonical && !synonyms.includes(alias)) {
        synonyms.push(alias);
      }
    }

    return synonyms;
  }
}
