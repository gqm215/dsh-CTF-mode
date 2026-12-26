"""Collaboration mechanism registry.

Mechanism 0 is the only implemented/default mechanism. Everything else is a
planned experiment and is deliberately rejected by init_campaign until it has
an implementation and a matched-task evaluation gate.
"""
from __future__ import annotations

from typing import Any


DEFAULT_MECHANISM_ID = 0

MECHANISMS: list[dict[str, Any]] = [
    {
        "id": 0,
        "key": "controlled_campaign",
        "name": "受控战役小队 / Controlled Campaign",
        "status": "implemented_default",
        "available": True,
        "summary": "Lead只做决策、上传下达与验收；控制面/中控负责拉题派题、队列、心跳和账本；主解新鲜上下文；独立审计按风险触发。",
        "components": [
            "单一确定性控制面：任务合同、队列/槽位、预算、心跳、事件outbox、证据账本",
            "Lead不做题、不拉题派题；Console做运营和异常，平台写/最终裁决归Lead",
            "每ticket一个强主解；默认不强铺多角色；risk-based Auditor + executable oracle",
            "profiles只是M0内部节奏：lean/balanced/sprint/deep/solo；可用--style-hint微调",
            "所有角色响应式：不sleep、不轮询等待、不调用wait_agent",
        ],
        "evidence": "工业界耐久状态机/审批/账本模式；CTF证据支持强单主解为基线、Planner–Executor小幅增益；本项目仅完成自动化工程验证，尚无真实比赛A/B提效结论。",
    },
    {
        "id": 1,
        "key": "independent_oracle_ensemble",
        "name": "独立多次尝试 + 可执行 Oracle 聚合",
        "status": "planned",
        "available": False,
        "summary": "同一题/同一假设的多条独立尝试，由题内checker或平台oracle选择，而不是LLM投票；适合可离散验证的候选/flag。",
        "evidence": "self-consistency/MoA有正面信号；成本随采样增长，CTF需oracle和预算上限。",
        "activation_gate": "先用同模型/同预算对照验证是否比单尝试提高真实解出且值得token；只对可执行oracle可判定的结果开放。",
    },
    {
        "id": 2,
        "key": "on_demand_specialists",
        "name": "Planner–Specialist 按需专家路由",
        "status": "planned",
        "available": False,
        "summary": "根据题型/卡点动态挂载领域专家或专项工具，不默认全部常驻。",
        "evidence": "D-CIPHER有温和增益；2026同预算研究报告架构主效应不显著、模型升级更关键；技能因果未证明。",
        "activation_gate": "先在多步web/取证等同质题做A/B，证明专家路由增益超过上下文/费用成本；skill仍不急于做。",
    },
    {
        "id": 3,
        "key": "persistent_worker_pool",
        "name": "持久工作者池 / 上下文复用",
        "status": "planned",
        "available": False,
        "summary": "固定少量热工作者复用上下文和工具会话，降低反复启动/冷环境成本；适合同域连续短任务。",
        "evidence": "工程上可省冷启动，但跨题上下文污染/旧假设残留风险未量化。",
        "activation_gate": "先测冷启动占比、跨题污染率和内存；默认仍用新鲜上下文。",
    },
    {
        "id": 4,
        "key": "structured_debate",
        "name": "结构化辩论 / 同行评审",
        "status": "planned_experimental",
        "available": False,
        "summary": "仅作为可选实验：让独立评审提出可执行反证/新证据，不以自由辩论多数票判成功。",
        "evidence": "多Agent辩论常不如self-consistency且更贵；AgentVerse发现正确者会被错误同伴说服。",
        "activation_gate": "必须带来新工具反馈/可执行测试；同题同预算对照无显著增益则不默认启用。",
    },
    {
        "id": 5,
        "key": "federated_teams",
        "name": "分层小队 / 跨运行时联合（A2A）",
        "status": "planned",
        "available": False,
        "summary": "多主机/跨组织时由团队级协调器接入外部专家；单机单赛事不默认使用。",
        "evidence": "A2A是跨异构Agent互操作协议，不提供预算、证据或持久编排；内部用增加复杂度。",
        "activation_gate": "确有外部/跨团队Agent且认证、幂等、审计、预算可落地后再开放。",
    },
]


def mechanism_by_id(mechanism_id: int) -> dict[str, Any] | None:
    return next((m for m in MECHANISMS if m["id"] == int(mechanism_id)), None)
