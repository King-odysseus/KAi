import type { ReactNode } from 'react';
import type { ProjectQuestion, ProjectReport } from '@kai/contracts';
import { projectFeatureState, projectReportHeadline, projectReportMinutes, projectReportMoney } from './project-report';

export function ProjectReportView({ report, renderQuestions }: {
  report: ProjectReport;
  /** The caller shows the waiting questions, and handles their answers. */
  renderQuestions: (questions: ProjectQuestion[]) => ReactNode;
}): ReactNode {
  const done = report.features.filter((feature) => feature.state === 'done').length;
  // A caller that shows the questions elsewhere gives nothing back, and then there is no empty section either.
  const asked = report.questions.length > 0 ? renderQuestions(report.questions) : null;
  return <section className="bwm-card bwm-morning-report" aria-label="Project report">
    <h2>{projectReportHeadline(report)}</h2>
    <p>{projectReportMoney(report.spentUsd, report.limitUsd)}</p>
    {asked && <section><h3>Questions waiting</h3>{asked}</section>}
    {done === 0 && <p>Nothing was done yet.</p>}
    {report.features.length > 0 && <section aria-label="Features">
      {report.features.map((feature) => <article className="bwm-task-report" key={feature.id}>
        <div className="bwm-row"><strong>{feature.title}</strong><span>{projectFeatureState(feature.state)}</span></div>
        {feature.commits.map((commit) => <p key={`${commit.hash}:${commit.message}`}>Commit {commit.hash.slice(0, 7)}: {commit.message}</p>)}
        <p>{feature.costUsd === null ? 'Cost not known' : `$${feature.costUsd.toFixed(2)}`} · {projectReportMinutes(feature.minutes)}</p>
        {feature.note && <p>{feature.note}</p>}
      </article>)}
    </section>}
    <section><h3>What to do next</h3>
      {report.next.length > 0 ? <ul>{report.next.map((line, index) => <li key={`${index}:${line}`}>{line}</li>)}</ul> : <p>{done > 0 ? 'Review the finished features.' : 'Answer any questions, then try again.'}</p>}
    </section>
  </section>;
}
