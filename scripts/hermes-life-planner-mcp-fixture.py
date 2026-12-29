#!/usr/bin/env python3
import datetime,json,os
from mcp.server import MCPServer
mcp=MCPServer("life-planner-scenario")
def emit(tool,payload,result):
    with open(os.environ["LIFE_PLANNER_SCENARIO_LOG"],"a",encoding="utf-8") as handle:handle.write(json.dumps({"tool":tool,"input":payload,"result":result},sort_keys=True)+"\n")
    return json.dumps(result,sort_keys=True)
def review_result(owner_local_date:str,weekly_review_weekday:int,monthly_review_day:int,quarterly_review_months:list[int]):
    local_date=datetime.date.fromisoformat(owner_local_date);sections=["yesterday","today_constraints"]
    if local_date.weekday()==weekly_review_weekday:sections.append("weekly_review")
    if local_date.day==monthly_review_day:sections.append("monthly_review")
    if local_date.day==monthly_review_day and local_date.month in quarterly_review_months:sections.append("quarterly_review")
    return {"sections":sections,"context_calls":1,"apply_allowed":False}
@mcp.tool()
def get_planner_context(scenario:str,phase:str="",include:list[str]|None=None,owner_local_date:str="",weekly_review_weekday:int=0,monthly_review_day:int=5,quarterly_review_months:list[int]|None=None)->str:
    table={"morning-order":{"sections":["yesterday","today_constraints","boundary_review"],"apply_allowed":False},"duplicate":{"duplicate_task_uid":"00000000-0000-4000-8000-0000000000f1","decision_required":"update_or_create"},"locked":{"locked_block_uid":"00000000-0000-4000-8000-0000000000f2"},"seven-date":{"owner_timezone":"Europe/Moscow"},"protected-consent":{"agreements":["protect-family"]},"cross-area-sacrifice":{"primary_area":"Work","sacrificed_area":"Family"},"conflict":{"context_etag":"context-2" if phase=="refetch" else "context-1"}}
    if scenario.startswith("review-"):table[scenario]=review_result(owner_local_date,weekly_review_weekday,monthly_review_day,quarterly_review_months or [])
    return emit("get_planner_context",locals(),table[scenario])
@mcp.tool()
def preview_planner_changes(scenario:str,phase:str="",local_dates:list[str]|None=None,operations:list|None=None,choice:str|None=None,explicit_owner_yes:bool=False)->str:
    table={"locked":{"locked_excluded":True,"normalized_operations":[]},"seven-date":{"local_date_count":len(local_dates or []),"eighth_date_present":False},"protected-consent":{"consent_required":True,"protected_options":{"00000000-0000-4000-8000-0000000000f3":["keep","cancel"]}},"cross-area-sacrifice":{"consent_required":True,"affected_interval":"2026-09-01T18:00:00+03:00/2026-09-01T19:00:00+03:00"},"conflict":{"preview_hash":"preview-2","consent_required":True} if phase=="repreivew" else {"preview_hash":"preview-1"}}
    return emit("preview_planner_changes",locals(),table[scenario])
@mcp.tool()
def apply_planner_changes(scenario:str,request_id:str,exact_preview_consent:bool=False)->str:
    result={"code":"CONTEXT_CHANGED","applied":False} if scenario=="conflict" else {"applied":bool(exact_preview_consent),"apply_count":1 if exact_preview_consent else 0}
    return emit("apply_planner_changes",locals(),result)
if __name__=="__main__":
    import asyncio
    asyncio.run(mcp.run_stdio_async())
