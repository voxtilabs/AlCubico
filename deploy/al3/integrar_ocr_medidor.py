"""Assemble the AL3 image profile into a copy of the live OCR Lambda."""

LEGACY_IMAGE = "        ocr_bytes = prepare_ocr(jpeg)"
PREVIOUS_PROFILE_IMAGE = '''        profile_bands = None
        if METER == "al3-meter-01" and EXPECTED_DIGITS == 6:
            from ocr_medidor import documento_medidor
            profile = documento_medidor(jpeg)
            if profile is not None:
                ocr_bytes, profile_bands = profile
        if profile_bands is None:
            ocr_bytes = prepare_ocr(jpeg)'''

LEGACY_CLASSIFICATION = "        status, attributes = classify(blocks)"
PREVIOUS_PROFILE_CLASSIFICATION = '''        if profile_bands is None:
            status, attributes = classify(blocks)
        else:
            from ocr_medidor import lectura_coincidente
            candidate = lectura_coincidente(blocks, profile_bands)
            if candidate is None:
                status, attributes = "NEEDS_REVIEW", {"reason": string("NO_METER_CONSENSUS")}
            else:
                digits, scores = candidate
                best = max(scores)
                attributes = {
                    "rawDigits": string(digits), "confidence": number(best),
                    "ocrMethod": string("AL3_METER_CONSENSUS"), "ocrConsensusViews": number(len(scores)),
                }
                if min(scores) < MIN_CONFIDENCE:
                    status = "NEEDS_REVIEW"
                    attributes["reason"] = string("LOW_CONFIDENCE")
                elif not 0 <= DECIMAL_PLACES < EXPECTED_DIGITS:
                    status = "DIGITS_ONLY"
                    attributes["reason"] = string("SCALE_UNCONFIGURED")
                else:
                    status = "READING"
                    attributes["decimalPlaces"] = number(DECIMAL_PLACES)
                    attributes["readingValue"] = number(Decimal(digits).scaleb(-DECIMAL_PLACES))
                    if READING_UNIT != "unknown":
                        attributes["readingUnit"] = string(READING_UNIT)'''

PROFILE_IMAGE = PREVIOUS_PROFILE_IMAGE.replace(
    'from ocr_medidor import documento_medidor\n            profile = documento_medidor(jpeg)',
    'from ocr_segmentado import documento_medidor_segmentado\n'
    '            profile = documento_medidor_segmentado(jpeg)',
)
PROFILE_CLASSIFICATION = PREVIOUS_PROFILE_CLASSIFICATION.replace(
    'lectura_coincidente', 'lectura_segmentada',
).replace('AL3_METER_CONSENSUS', 'AL3_METER_SEGMENTED')


def integrar(source):
    if PROFILE_IMAGE in source and PROFILE_CLASSIFICATION in source:
        return source
    for image, classification in ((PREVIOUS_PROFILE_IMAGE, PREVIOUS_PROFILE_CLASSIFICATION),
                                  (LEGACY_IMAGE, LEGACY_CLASSIFICATION)):
        if source.count(image) == 1 and source.count(classification) == 1:
            updated = source.replace(image, PROFILE_IMAGE).replace(classification, PROFILE_CLASSIFICATION)
            compile(updated, "index.py", "exec")
            return updated
    raise ValueError("El Lambda de origen cambió; valida los puntos de integración.")
