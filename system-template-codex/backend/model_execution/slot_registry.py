from scripts.model_execution import (
    CAPABILITIES,
    MODELS,
    REASONING_LEVELS,
    slot_name,
)


def all_slots() -> list[str]:
    return [
        slot_name(capability, model, reasoning)
        for capability in CAPABILITIES
        for model in MODELS
        for reasoning in REASONING_LEVELS
    ]


__all__ = ['all_slots', 'slot_name']
