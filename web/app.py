import json

from flask import Flask, Response, jsonify, render_template, request, stream_with_context
from werkzeug.middleware.proxy_fix import ProxyFix

from pathfinder_ucd_modern.core.config import AUDIT_LOG_ENABLED, FLASK_DEBUG, MAX_CONTENT_LENGTH, TRUST_PROXY, WEB_PORT
from pathfinder_ucd_modern.services.AuditLogService import AuditLogService
from pathfinder_ucd_modern.services.ChangeMajorQueryService import ChangeMajorQueryService
from pathfinder_ucd_modern.services.LLMChatService import LLMChatService
from pathfinder_ucd_modern.services.RmpQueryService import RmpQueryService
from pathfinder_ucd_modern.web.security import configure_security, request_meta, sanitize_chat_payload


def create_app():
    app = Flask(
        __name__,
        template_folder="templates",
        static_folder="static",
    )
    if TRUST_PROXY:
        app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)
    app.config["MAX_CONTENT_LENGTH"] = MAX_CONTENT_LENGTH
    query_service = RmpQueryService()
    changemajor_service = ChangeMajorQueryService()
    chat_service = LLMChatService(query_service, changemajor_service=changemajor_service)
    audit_service = AuditLogService() if AUDIT_LOG_ENABLED else None

    configure_security(app)

    @app.get("/")
    def index():
        return render_template("index.html")

    @app.get("/healthz")
    def healthz():
        return jsonify({"ok": True})

    @app.get("/robots.txt")
    def robots_txt():
        return Response(
            "User-agent: *\nDisallow: /\n",
            mimetype="text/plain; charset=utf-8",
        )

    @app.errorhandler(413)
    def request_too_large(_error):
        return jsonify({"error": "Request body too large"}), 413

    @app.post("/api/chat")
    def chat():
        payload = request.get_json(silent=True) or {}
        try:
            message, history = sanitize_chat_payload(payload)
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400

        trace = audit_service.start_chat(
            message=message,
            history=history,
            request_meta=request_meta(),
        ) if audit_service else None
        try:
            result = chat_service.chat(
                message=message,
                cards=payload.get("cards") or [],
                history=history,
                audit_recorder=trace.record if trace else None,
            )
            if trace:
                trace.finish(status="ok", final_response=result.get("answer"))
            return jsonify(result)
        except Exception as exc:
            if trace:
                trace.finish(status="error", error=str(exc))
            return jsonify({"error": str(exc)}), 500

    @app.post("/api/chat/stream")
    def chat_stream():
        payload = request.get_json(silent=True) or {}
        try:
            message, history = sanitize_chat_payload(payload)
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400

        trace = audit_service.start_chat(
            message=message,
            history=history,
            request_meta=request_meta(),
        ) if audit_service else None

        def generate():
            final_parts = []
            error_text = None
            try:
                for event in chat_service.stream_chat(
                    message=message,
                    history=history,
                    audit_recorder=trace.record if trace else None,
                ):
                    if event.get("type") == "delta":
                        final_parts.append(event.get("content") or "")
                    yield json.dumps(event, ensure_ascii=False) + "\n"
            except Exception as exc:
                error_text = str(exc)
                yield json.dumps({"type": "error", "message": str(exc)}, ensure_ascii=False) + "\n"
            finally:
                if trace:
                    trace.finish(
                        status="error" if error_text else "ok",
                        final_response="".join(final_parts),
                        error=error_text,
                    )

        return Response(
            stream_with_context(generate()),
            mimetype="application/x-ndjson; charset=utf-8",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    @app.get("/api/professors")
    def professors():
        query = request.args.get("q", "")
        limit = request.args.get("limit", default=12, type=int)
        return jsonify({"cards": query_service.search_professors(query, limit)})

    @app.get("/api/courses/<path:course>")
    def course_professors(course):
        limit = request.args.get("limit", default=12, type=int)
        return jsonify(query_service.professors_for_course(course, limit))

    @app.get("/api/professors/<professor_id>/reviews")
    def professor_reviews(professor_id):
        course = request.args.get("course")
        limit = request.args.get("limit", default=8, type=int)
        return jsonify(query_service.professor_reviews(professor_id, course, limit))

    @app.post("/api/reviews/search")
    def review_search():
        payload = request.get_json(silent=True) or {}
        return jsonify(query_service.search_reviews_by_keywords(
            keywords=payload.get("keywords") or [],
            professor_numeric_id=payload.get("professor_numeric_id"),
            course_code=payload.get("course_code"),
            limit=int(payload.get("limit") or 20),
        ))

    @app.get("/api/changemajor")
    def changemajor():
        major = request.args.get("q") or request.args.get("major")
        college = request.args.get("college")
        search = request.args.get("search")
        limit = request.args.get("limit", default=5, type=int)
        return jsonify(changemajor_service.query_majors(
            major_name=major,
            college=college,
            search=search,
            limit=limit,
        ))

    return app


app = create_app()


if __name__ == "__main__":
    app.run(debug=FLASK_DEBUG, port=WEB_PORT)
