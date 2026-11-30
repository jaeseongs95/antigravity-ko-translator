# Release Notes — `v3.2.9` (EN / KO)

## English

### Summary
`v3.2.9` delivers a comprehensive performance, memory, network, and bundle optimization pass across the entire `ko-thought-translator` runtime (`src/core`, `src/runtime`, `src/adapters/antigravity`, and `scripts/build.js`) while preserving 100% behavioral compatibility, Rule 6 (zero SonarQube exclusions/suppressions), and Rule 7 (strict behavioral verification).

### Key Optimizations
1. **Minified Deterministic Bundle (`scripts/build.js`)**:
   - Enabled `esbuild` minification (`minify: true`, `keepNames: true`) so `dist/renderer.js` shrinks by **~44.7%** (`540,486 B` → `~298.7 KB`) with `0` Extenra AST violations and faster script parse/compile times on Desktop and Remote Web.
2. **DOM Localization & TreeWalker Hotpath (`src/adapters/antigravity/ui-localizer.js`)**:
   - Reordered text-node processing to perform `O(1)` empty/already-translated and dictionary lookup checks before calling exclusion checks, added per-pass parent exclusion memoization, added `TreeWalker` tag/no-attribute fast pruning, eliminated duplicate `el.closest('[data-testid]')` calls, and pre-filtered `localizeAttributesInRoot` candidates before exclusion checks (**4.2× faster** steady-state scans).
3. **Observer, Trigger & Thinking Scan Deduplication (`observer-scheduler.js`, `bootstrap.js`, `trigger-controller.js`, `thinking-translator.js`, `dom-tokenizer.js`)**:
   - Removed unused `'style'` and `'aria-hidden'` attributes from `MutationObserver.attributeFilter` to stop CSS/animation mutation record storms.
   - Eliminated duplicate `scanTriggerButtonsSync` calls between `observer-scheduler`/`bootstrap` and `thinking-translator` (`{ skipTriggerScan: true }`), reduced trigger `querySelectorAll` sweeps and `O(N × U)` latest-turn queries to `O(N)`, and cached overlay CSS injection in `bootstrap.js`.
   - Moved `thinking-translator` unchanged-snapshot fast-exit ahead of expensive language/code-block checks, and added a zero-`cloneNode` fast path in `dom-tokenizer.js` for plain paragraphs without inline code/links (**10.7× faster**).
4. **Dictionary Pattern Matcher & Tokenizer (`workbench-ui.js`, `dictionary-port.js`, `text-tokenizer.js`)**:
   - Added pure-Korean fast-reject, digit/first-character pattern dispatch, `Map` `O(1)` tool-clause lookup, first-character dynamic verb buckets, precompiled regex constants, and LRU promotion in `dictionary-port.js` (**4.9× faster** uncached misses, **2.8× faster** uncached hits).
   - Replaced dynamic `new RegExp` compilation in `isInvalidCachedOrTranslatedText` with precompiled token-set verification, and added symbol guards + zero-allocation character counting in `isAlreadyKoreanOrNonEnglish`.
5. **Translation Service Concurrency & Cache (`src/core/translation-service.js`)**:
   - Upgraded `inflightMap` to reference-counted `AbortSignal`-aware deduplication so concurrent identical requests share a single upstream API/LLM call while still aborting upstream immediately when all waiters cancel.
   - Replaced `O(N)` `queue.shift()` / `splice()` with an `O(1)` head-pointer queue, added LRU promotion on cache hits, and replaced `localeCompare` in `hydrateCache` with codepoint comparison (**1.57× faster** hydration).

---

## 한국어

### 요약
`v3.2.9`는 `ko-thought-translator`의 전체 런타임(`src/core`, `src/runtime`, `src/adapters/antigravity`, `scripts/build.js`)에 걸쳐 성능·메모리·네트워크·번들 크기를 전면 최적화한 릴리스입니다. 기존 공개 API·보안 경계·Rule 6(무제외)·Rule 7(행위 기반 테스트)을 100% 유지하면서 전 계층 핫패스를 대폭 가속했습니다.

### 주요 최적화 내역
1. **결정적 번들 크기 44.7% 절감 (`scripts/build.js`)**:
   - `esbuild` minification(`minify: true`, `keepNames: true`) 적용으로 `dist/renderer.js` 크기를 `540,486 B` → `~298.7 KB`로 축소했으며 Extenra AST 보안 스캔 0건 위반을 유지합니다.
2. **정적 UI DOM 로컬라이저 4.2배 가속 (`src/adapters/antigravity/ui-localizer.js`)**:
   - 이미 번역 완료되었거나 사전에 없는 노드를 무거운 조상 제외 판정 전에 `O(1)`로 선제 스킵하고, 스캔 패스 내 부모 제외 판정 메모이제이션, `TreeWalker` 태그·무속성 fast pruning, `el.closest('[data-testid]')` 중복 호출 제거, `localizeAttributesInRoot` 선제 사전 조회를 적용했습니다.
3. **옵저버·트리거·추론 스캔 중복 제거 (`observer-scheduler.js`, `bootstrap.js`, `trigger-controller.js`, `thinking-translator.js`, `dom-tokenizer.js`)**:
   - `MutationObserver.attributeFilter`에서 콜백이 사용하지 않는 `'style'`·`'aria-hidden'`을 제거해 CSS 애니메이션·커서 깜빡임으로 인한 불필요한 MutationRecord 폭풍을 차단했습니다.
   - `observer-scheduler`/`bootstrap`과 `thinking-translator` 간의 중복 `scanTriggerButtonsSync` 호출을 제거(`{ skipTriggerScan: true }`)하고, 최신 턴 판정을 `O(N)`으로 단축했으며, `bootstrap.js`의 오버레이 CSS 주입을 캐싱했습니다.
   - `thinking-translator.js`의 스냅샷 무변경 조기 리턴을 언어/코드블록 판별 이전으로 앞당기고, 인라인 코드·링크가 없는 일반 문단에 대해 `dom-tokenizer.js`의 `cloneNode(true)` 생략 고속 경로(**10.7배 가속**)를 추가했습니다.
4. **사전 패턴 매처 및 토크나이저 최적화 (`workbench-ui.js`, `dictionary-port.js`, `text-tokenizer.js`)**:
   - 순수 한글 즉시 탈출 가드, 숫자·첫 글자 분기 디스패치, `Map` `O(1)` 도구 구문 조회, 동적 동사 첫 글자 버킷, 사전 컴파일 정규식 상수, `dictionary-port.js` LRU 승격으로 미매칭 스캔 **4.9배**·패턴 매칭 **2.8배** 가속을 달성했습니다.
   - `isInvalidCachedOrTranslatedText`의 루프 내 `new RegExp` 동적 컴파일을 제거하고, `isAlreadyKoreanOrNonEnglish`에 기호 존재 가드와 무할당 카운팅을 적용했습니다.
5. **번역 서비스 동시성 및 캐시 최적화 (`src/core/translation-service.js`)**:
   - `AbortSignal` 전달 시에도 동일 텍스트의 중복 네트워크/LLM 요청을 1회로 병합하고 모든 대기자가 취소할 때 즉시 상위 요청을 중단하는 참조 카운트 공유 Inflight를 도입했습니다.
   - `O(1)` 헤드 포인터 큐, 캐시 히트 시 LRU 승격, `hydrateCache` 코드포인트 정렬(**1.57배 가속**)을 적용했습니다.
