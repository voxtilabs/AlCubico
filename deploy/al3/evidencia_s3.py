"""Serve one original from the meter's private evidence prefix."""

import base64
from contextlib import closing
from functools import lru_cache
import hmac
import json
import os
import re

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

MAX_BYTES = 2 * 1024 * 1024
PHOTO_PATH = re.compile(r"/foto/([0-9a-f]{32})\.jpg")


def json_response(status, payload):
    return {
        "statusCode": status,
        "headers": {"content-type": "application/json; charset=utf-8", "cache-control": "no-store"},
        "body": json.dumps(payload),
    }


def lambda_handler(event, _context):
    expected = os.environ.get("AL3_SOURCE_TOKEN", "")
    supplied = (event.get("headers") or {}).get("authorization", "")
    if len(expected) < 32 or not isinstance(supplied, str) or not supplied.isascii() \
            or not hmac.compare_digest(supplied, "Bearer " + expected):
        return json_response(401, {"error": "unauthorized"})
    return read_photo(event, json_response) or json_response(404, {"error": "not_found"})


@lru_cache(maxsize=1)
def s3():
    return boto3.client("s3", config=Config(connect_timeout=2, read_timeout=4,
                                          retries={"total_max_attempts": 1}))


def read_photo(event, json_response):
    match = PHOTO_PATH.fullmatch(event.get("rawPath") or "")
    if not match:
        return None
    if event.get("requestContext", {}).get("http", {}).get("method") != "GET":
        return json_response(405, {"error": "method_not_allowed"})
    bucket = os.environ.get("AL3_EVIDENCE_BUCKET")
    if not bucket or os.environ.get("METER_ID") != "al3-meter-01":
        return json_response(503, {"error": "evidence_unavailable"})
    try:
        result = s3().get_object(Bucket=bucket, Key=f"original/al3-meter-01/{match[1]}.jpg")
        with closing(result["Body"]) as body:
            if not 1 <= result["ContentLength"] <= MAX_BYTES or result["ContentType"] != "image/jpeg":
                return json_response(422, {"error": "invalid_evidence"})
            jpeg = body.read(MAX_BYTES + 1)
    except ClientError as error:
        status = 404 if error.response["Error"]["Code"] == "NoSuchKey" else 503
        return json_response(status, {"error": "evidence_unavailable"})
    except BotoCoreError:
        return json_response(503, {"error": "evidence_unavailable"})
    if len(jpeg) != result["ContentLength"] or not jpeg.startswith(b"\xff\xd8\xff") or not jpeg.endswith(b"\xff\xd9"):
        return json_response(422, {"error": "invalid_evidence"})
    return {
        "statusCode": 200,
        "headers": {"content-type": "image/jpeg", "cache-control": "private, no-store",
                    "x-content-type-options": "nosniff"},
        "isBase64Encoded": True,
        "body": base64.b64encode(jpeg).decode("ascii"),
    }
