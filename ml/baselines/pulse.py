"""Reference detectors. None means unscorable, never a negative prediction."""
from statistics import fmean, pstdev


def fixed(count, policy):
    return None if count is None else count >= policy.fixed_cases


def rolling(count, history, policy):
    if count is None or len(history) < policy.min_history:
        return None
    return count >= fmean(history) + policy.rolling_sigma * max(policy.scale_floor, pstdev(history))
