from flask import Flask, request, jsonify, render_template , send_from_directory
from flask_cors import CORS
from scoring import calculate_score
import json, os, datetime

app = Flask(__name__)
CORS(app)  # allows frontend to talk to your server

EVENTS_FILE = "events.json"

def load_events():
    if not os.path.exists(EVENTS_FILE):
        return []
    with open(EVENTS_FILE) as f:
        return json.load(f)

def save_events(events):
    with open(EVENTS_FILE, "w") as f:
        json.dump(events, f, indent=2)

# ── Receive violations from frontend
@app.route("/api/log-event", methods=["POST"])
def log_event():
    data = request.json
    events = load_events()
    events.append({
        "studentName": data.get("studentName"),
        "examName":    data.get("examName"),
        "type":        data.get("type"),
        "severity":    data.get("severity"),
        "detail":      data.get("detail"),
        "timestamp":   data.get("timestamp"),
    })
    save_events(events)
    return jsonify({"status": "logged"})

# ── Get credibility report for one student
@app.route("/api/report/<student_name>", methods=["GET"])
def get_report(student_name):
    events = load_events()
    student_events = [e for e in events if e["studentName"] == student_name]
    score = calculate_score(student_events)
    return jsonify({
        "studentName": student_name,
        "credibilityScore": score,
        "totalViolations": len(student_events),
        "violations": student_events
    })

# ── Get all students summary (for dashboard)
@app.route("/api/students", methods=["GET"])
def get_students():
    events = load_events()
    students = {}
    for e in events:
        name = e["studentName"]
        if name not in students:
            students[name] = []
        students[name].append(e)
    
    result = []
    for name, evs in students.items():
        score = calculate_score(evs)
        result.append({
            "name": name,
            "credibilityScore": score,
            "totalViolations": len(evs),
            "highRisk": len([e for e in evs if e["severity"]=="HIGH"]),
            "riskLevel": "HIGH" if score<50 else "MEDIUM" if score<80 else "LOW"
        })
    return jsonify(result)

# ── Teacher dashboard page
# ── Serve Frontend Files ──────────────────
@app.route("/exam")
def exam():
    return send_from_directory("frontend", "index.html")

@app.route("/middle_ware.js")
def middleware():
    return send_from_directory("frontend", "middle_ware.js")
@app.route("/dashboard")
def dashboard():
    return render_template("dashboard.html")

if __name__ == "__main__":
    app.run(debug=True, port=5000,host="0.0.0.0")
    