/**
 * The portfolio kit — everything a portfolio needs that is not its design.
 *
 *   import { useProfile, useInView, ExternalLink, pad } from "@/portfolios/kit";
 *
 * - Data:        useProfile() → the normalized Profile (see ./profile.ts), profileEntries
 *                (every item the completeness rule requires, as one typed list)
 * - Labels:      periodLabel (role "Present" / study "in progress" dates), toRoman
 * - Hooks:       hydration-safe environment/time/element/keyboard hooks, useKey (+ yieldToControls;
 *                single printable-character bindings obey the navigator's "Single-key shortcuts"
 *                switch, see kit/shortcuts), useScrollReveal, useActiveSection, useMotionControl,
 *                useLocationHash, setLocationHash
 * - Components:  SocialIcon, ExternalLink, VisuallyHidden, MailGlyph, WebsiteGlyph, LiveRegion
 * - Utils:       pad, clamp, lerp, formatIsoDate, postedLabel, seededRandom, createRng,
 *                isModifiedClick, setupCanvas, supportsWebGL("webgl" | "webgl2")…
 * - Geometry:    round, polar, svgPath, svgPathWith, arcPath, sectorPath, ease, damp, TAU, DEG,
 *                mod, wrapAngle, angleDelta, springStep; Rect helpers (roundRect, rectsOverlap,
 *                rectInside, inflateRect, unionRects); label placement (labelCandidates, placeLabels)
 * - Loop:        useFrameLoop, createFrameLoop, observeCanvas
 * - Layout:      onFontsReady, observeLayout, useMeasuredLayout, sameLayout
 * - Packing:     partitionOrdered, paginateOrdered, partitionGroups, paginateGroups, sliceRuns
 * - Canvas text: canvasFontOf, measureTextWidth, clearTextMeasureCache, splitGraphemes, ellipsize,
 *                wrapCanvasText, fitFontSize
 * - Noise:       createValueNoise2D/3D, createSimplexNoise2D/3D, fbm2D/3D, createCurlNoise2D,
 *                glslNoiseSeed, GLSL_HASH, GLSL_VALUE_NOISE, GLSL_SIMPLEX_NOISE, GLSL_FBM, GLSL_NOISE
 * - Lazy scene:  useLazyScene (mount a dynamically imported WebGL scene near the viewport, with
 *                probe, retry, context-loss remount and cleanup)
 * - A11y:        prefersReducedMotion, scrollToElement, focusElement, rovingNext,
 *                useRovingFocus (direction "ltr" | "rtl"), useTabs, useDialog, copyText,
 *                useCopyToClipboard, useFindableHidden, useFindablePanels, useAfterCommit
 * - Stage focus: useStageFocus, SkipLink (keyboard access for pinned, scroll-scrubbed stages)
 * - Gesture:     useDragGesture (wheel and pinch: `@/portfolios/kit/wheel`, below)
 * - Storage:     createStoredValue
 * - Audio:       createAudioEngine, useAudioEngine, isAudioSupported
 * - Physics:     createVerletWorld, buildRope, buildCloth (ropes, chains, strings, cloth)
 * - Evidence:    skillEvidence, SKILL_EVIDENCE, describeMatch (reviewed skill → project links)
 * - Navigator:   NAV_FOOTPRINT, navClearance, navRect (CSS: var(--nav-clear-top|right|bottom|left))
 * - Record:      recordLines, linkInventory, splitSentences, isAbbreviation (every line and URL
 *                of the record with stable ids and citations); registrableDomain, platformOf,
 *                isSharedPlatform, HOST_TAXONOMY (host rules)
 * - Scales:      linearScale, bandScale, pointScale, monthScale, niceTicks, niceDomain, tickStep,
 *                stepDecimals, formatTick, formatNumber, trimFloat, monthOrdinal, fromMonthOrdinal,
 *                monthLabel
 * - Table twin:  ChartTable, sortRows, compareCells, isEmptyCell (sortable, selectable data table
 *                that mirrors a chart)
 * - Assets:      avatarImage (static import for next/image)
 *
 * Not re-exported (import by path). The production build does not split this index per route:
 * every kit export any portfolio uses ships in one chunk that every portfolio route loads. So
 * niche or heavy modules stay out of it, and only the pages that use them carry them:
 * - `@/portfolios/kit/ink` (inkPath, inkPath2D, inkOutline, outlineToPath, inkSlice,
 *   polylineLength, INK_PRESETS, inkStrokes, createBoil, boilPoints, boilFrame, roughPaths).
 *   It imports perfect-freehand and roughjs, so only pages that draw ink should carry it. It is
 *   pure (no React, no DOM except the client-only inkPath2D), so Server Components may call it.
 * - `@/portfolios/kit/verbs`: leadVerb, verbOf, VERB_LEXICON, NOUN_LIKE_BASE (reviewed lead-verb
 *   lexicon; the table is data).
 * - `@/portfolios/kit/spatial`: spatialNext, spatialRovingNext, spatialDirectionOf,
 *   useSpatialRoving (arrow keys over 2D positions); camera maths (IDENTITY_CAMERA,
 *   cameraToScreen, cameraToWorld, zoomCameraAt, clampCamera, fitCamera, revealCamera,
 *   interpolateCamera, wheelZoomFactor, cameraTransformCss), useSvgCamera, useCameraView.
 * - `@/portfolios/kit/optics`: circleOfConfusion, hyperfocal, dofLimits, fovFromFocal,
 *   magnification, loupeMagnification, loupeFocalLength, dioptres, fromDioptres,
 *   defocusDioptres, dioptreScale, blurRadiusPx, fNumberAt, SENSOR_FORMATS, F_STOPS.
 * - `@/portfolios/kit/timeline`: createCueTimeline, toFrame, fromFrame, formatTimecode (seconds),
 *   wordTimings, useTimelinePlayer (play/pause/seek/step/rate transport).
 * - `@/portfolios/kit/rig`: solveTwoBone, bendSide, curveLimb, defineSkeleton, forwardKinematics,
 *   segmentDistance, mixPoses, mixPoints, createPoseSpring, createTimeline (keyframed value
 *   track, not the cue timeline), createPoseTimeline, beat, bump, steppedTime, drawingIndex
 *   (ms), createWalk, gaitPreset, mixGait, gaitForSpeed, treadGround, squashAbout, applySquash,
 *   createSpringChain, lintMotion (motion maths for drawn figures; no look).
 *
 *   Record and dates (pure, safe in Server Components):
 * - `@/portfolios/kit/calendar`: civil dates in UTC, months 0–11, weekday 0 = Monday
 *   (CivilDate, parseIsoDay, formatIsoDay, toCivil, civilDateFromUtc, dayNumber, fromDayNumber,
 *   addDays, daysBetween, compareDays, weekday, isoWeek, isoWeeksInYear, startOfIsoWeek,
 *   dayOfYear, dateOfDayOfYear, commonYearDay, dateOfCommonYearDay, isLeapYear, daysInMonth,
 *   daysInYear, monthOrdinalOfDay, monthDistance, monthDays).
 * - `@/portfolios/kit/dated`: datedEvents (every start, end and dated post once, with
 *   precision and honest captions), monthsCovered, monthRange, overlapSpan, monthsOverlap,
 *   periodContains, monthsSinceEnd, concurrency, recordStateAt.
 * - `@/portfolios/kit/relations`: recordRelations (typed, evidenced edges between records),
 *   statedLinks, linkedProjects, RELATION_TYPES, RELATION_RULES, SUMMARY_NODE, normalizeUrl,
 *   sameSite, hostFamily, isGenericHost, GENERIC_HOSTS, GENERIC_TITLES.
 * - `@/portfolios/kit/voice`: voicedLines, firstPersonLines, voiceOf, isProseLine,
 *   firstPersonWords, isFirstPerson, VOICE_RULE, FIRST_PERSON_WORDS.
 * - `@/portfolios/kit/source`: sourceItems (resume-data.json in file order with JSON paths),
 *   jsonPathOf, formatJsonPath, SOURCE_KEY_ORDER.
 * - `@/portfolios/kit/traits`: createTraits, traitHash, traitRandom, normalizeTraitSeed, fmix32
 *   (key-addressed seeded traits: adding one never shifts the others).
 *
 *   Text (pure unless noted):
 * - `@/portfolios/kit/words`: wordTokens, wordCount, sentenceRanges, readingTime,
 *   formatReadingTime, READING_WPM, READING_WPM_NOTE.
 * - `@/portfolios/kit/linebreak`: wordItems, breakTotalFit (Knuth-Plass), breakGreedy, setLine,
 *   fitnessClass, FITNESS_NAMES, PENALTY_INFINITY.
 * - `@/portfolios/kit/braille`: brailleText, brailleCells (uncontracted UEB with source offsets),
 *   brailleCell, cellDots, describeDots, dotColumns, columnBars, BLANK_CELL, UNKNOWN_CELL,
 *   BRAILLE_SYMBOLS, BRAILLE_TEXT_NOTE, BRAILLE_PATTERN_NOTE.
 * - `@/portfolios/kit/highlights` (client): useHighlightScope, createHighlightScope, textRanges,
 *   supportsHighlights (CSS Custom Highlight API with an overlay fallback).
 *
 *   Geometry, graphs and colour (pure):
 * - `@/portfolios/kit/polygon`: signedArea, centroid, polygonBounds, pointInPolygon, convexHull,
 *   simplify, chaikin, halfPlaneThrough, bisectorHalfPlane, clipByHalfPlane, insetConvex,
 *   lineSpans, lineRows, superellipse, polygonPath, createOneEuroFilter, createPointFilter.
 * - `@/portfolios/kit/sampling`: poissonDisc, kernelDensityGrid, marchingSquares.
 * - `@/portfolios/kit/hex`: hex grids (hex, hexKey, hexToPixel, pixelToHex, hexPolygon,
 *   hexCorners, hexNeighbors, hexDistance, hexRing, hexSpiral, hexFloodFill, nearestHex,
 *   hexClusters, hexOutline, hexOutlinePath, hexLattice, hexFillOrder, HEX_DIRECTIONS…).
 * - `@/portfolios/kit/graph`: buildGraph, bfs, bfsPath, dijkstra (turnCost, heuristic), astar,
 *   gridPath, minimumSpanningTree, tourRounds, tourCrossings, routePolyline, polylineSampler.
 * - `@/portfolios/kit/cluster`: jaccard, jaccardDistances, agglomerate, cutTree,
 *   dendrogramOrder, symmetricEigen, classicalMDS.
 * - `@/portfolios/kit/color`: OKLab/OKLCH (parseHex, formatHex, toOklch, oklchToHex,
 *   gamutMapOklch, maxChroma, deltaEOK…), WCAG contrast (contrastRatio, formatContrast,
 *   CONTRAST, nudgeToContrast, nearestPassingIndex, relativeLuminance), greyFromLstar,
 *   COLOR_NAMES, nearestName, visibleSpectrumStops.
 * - `@/portfolios/kit/astro`: julianDay, sunPosition, solarDeclination, equationOfTime,
 *   sunHorizontal, analemmaPoints, moonPhase, moonIllumination, moonAge, lunarPhasesBetween,
 *   newMoonsBetween, lunationNumber, terminatorPath, SYNODIC_MONTH.
 * - `@/portfolios/kit/scenery`: ridgelines, skyGrade, SKY_KEYFRAMES, SKY_PHASES (pure);
 *   createSpriteAtlas (client only), spriteAtlasLayout.
 *
 *   Interaction (client hooks):
 * - `@/portfolios/kit/controls`: useSlider, useScrubValue (APG slider and spinbutton),
 *   snapToStep, stepBy, lastValue, fractionOf, valueAtFraction, stopAt, rubberBand.
 * - `@/portfolios/kit/wheel`: useCooperativeWheel, usePinch, wheelDelta, isTrackpadPinch.
 * - `@/portfolios/kit/shortcuts`: useSingleKeyShortcuts, singleKeyShortcutsEnabled,
 *   setSingleKeyShortcuts, isCharacterKey, isCharacterShortcut, isCharacterShortcutOff,
 *   SINGLE_KEY_SHORTCUTS_STORAGE_KEY (the navigator's switch; useKey already obeys it).
 * - `@/portfolios/kit/hotspots`: useHotspotLayer, hotspotRovingNext, fitViewBox (focusable
 *   DOM buttons over a canvas, SVG or WebGL scene).
 * - `@/portfolios/kit/text-texture` (client, no three import): createLabelAtlas,
 *   createTextBand, bandSpanAt, createTextHeightfield, heightAt, heightfieldNormals,
 *   blurChannel, shelfPack, releaseTextTexture, TEXT_TEXTURE_LIMITS.
 *
 *   These have no npm dependencies; a static import is fine. Everything else still comes from
 *   this index (`import { round, useKey } from "@/portfolios/kit"`).
 *
 * Not re-exported (import by path, only from a module that is itself loaded with a dynamic
 * `import()`, typically the `load` of useLazyScene):
 * - `@/portfolios/kit/three`  (createThreeStage, disposeObject3D, projectToScreen). It imports
 *   three.
 * - `@/portfolios/kit/shader` (createShaderStage, supportsWebGL2, ShaderStageError,
 *   ShaderCompileError). A raw WebGL2 stage; pages without a shader shouldn't carry it.
 *   Its GLSL noise chunks come from this index (GLSL_*).
 */
export * from "./profile";
export * from "./labels";
export * from "./context";
export * from "./hooks";
export * from "./components";
export * from "./utils";
export * from "./geometry";
export * from "./loop";
export * from "./layout";
export * from "./pack";
export * from "./canvas-text";
export * from "./noise";
export * from "./lazy-scene";
export * from "./a11y";
export * from "./live-region";
export * from "./stage-focus";
export * from "./gesture";
export * from "./storage";
export * from "./audio";
export * from "./verlet";
export * from "./skill-evidence";
export * from "./nav";
export * from "./record";
export * from "./scale";
export * from "./chart-table";
// verbs, spatial, optics, timeline, rig, ink and the /201+ modules (calendar, dated, relations,
// voice, source, traits, words, linebreak, braille, highlights, polygon, sampling, hex, graph,
// cluster, color, astro, scenery, controls, wheel, shortcuts, hotspots, text-texture): import
// by path (see the header).
export { default as avatarImage } from "@/assets/avatar.jpg";
