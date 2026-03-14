def calculate_score(violations):
    """
    Starts at 100, deducts points per violation severity.
    HIGH   = -15 points
    MEDIUM = -7  points
    LOW    = -3  points
    """
    weights = {
        "HIGH":   15,
        "MEDIUM":  7,
        "LOW":     3
    }
    
    penalty = 0
    for v in violations:
        penalty += weights.get(v.get("severity", "LOW"), 3)
    
    score = max(0, 100 - penalty)
    return score

def get_risk_label(score):
    if score >= 80:
        return "LOW RISK"
    elif score >= 50:
        return "MEDIUM RISK"
    else:
        return "HIGH RISK"