import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';

let timeTracker: TimeTracker | undefined;

export function activate(context: vscode.ExtensionContext) {
    timeTracker = new TimeTracker(context);
    timeTracker.start();

    const reportProvider = new ReportTreeProvider(timeTracker);
    const treeView = vscode.window.createTreeView('timeTracker.reportView', { treeDataProvider: reportProvider });
    context.subscriptions.push(treeView);

    context.subscriptions.push(
        vscode.commands.registerCommand('timeTracker.showReport', () => timeTracker?.showReport()),
        vscode.commands.registerCommand('timeTracker.toggleTracking', () => timeTracker?.toggleTracking()),
        vscode.commands.registerCommand('timeTracker.refreshReport', () => reportProvider.refresh()),
        vscode.commands.registerCommand('timeTracker.showDashboard', () => timeTracker?.showDashboard()),
        vscode.commands.registerCommand('timeTracker.expandAll', () => reportProvider.expandAll(treeView)),
        vscode.commands.registerCommand('timeTracker.collapseAll', () => reportProvider.collapseAll(treeView)),
        vscode.commands.registerCommand('timeTracker.exportCsv', () => timeTracker?.exportCsv()),
        timeTracker,
        reportProvider
    );
}

class TimeTracker implements vscode.Disposable {
    private currentProject: string | null = null;
    private currentFile: string | null = null;
    private startTime: number | null = null;
    private isTracking: boolean = true;
    private timeData: Record<string, Record<string, number>> = {};
    private trackInterval: number;
    private timer: NodeJS.Timeout | null = null;
    private saveTimer: NodeJS.Timeout | null = null;
    private disposables: vscode.Disposable[] = [];
    private statusBarItem: vscode.StatusBarItem;
    private outputChannel: vscode.OutputChannel;
    private context: vscode.ExtensionContext;

    constructor(context: vscode.ExtensionContext) {
        this.context = context;
        this.timeData = context.globalState.get('timeData', {});
        this.trackInterval = vscode.workspace.getConfiguration('timeTracker').get('trackInterval', 60) * 1000;
        this.statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
        this.statusBarItem.command = 'timeTracker.toggleTracking';
        this.disposables.push(this.statusBarItem);
        this.outputChannel = vscode.window.createOutputChannel('Time Tracker');
        this.disposables.push(this.outputChannel);
    }

    start() {
        this.disposables.push(vscode.window.onDidChangeActiveTextEditor(this.handleEditorChange.bind(this)));
        this.disposables.push(vscode.window.onDidChangeWindowState(this.handleWindowState.bind(this)));
        this.timer = setInterval(() => this.updateCurrentTime(), this.trackInterval);
        this.saveTimer = setInterval(() => this.save(), 300000);  // save every 5 min
        const activeEditor = vscode.window.activeTextEditor;
        if (activeEditor) this.handleEditorChange(activeEditor);
        this.isTracking = vscode.window.state.focused;
        this.updateStatusBar();
    }

    private handleEditorChange(editor: vscode.TextEditor | undefined) {
        if (!editor || !this.isTracking) return;
        const now = Date.now();
        this.updateCurrentTime(now);
        this.currentFile = editor.document.uri.toString();
        this.currentProject = this.getProject(editor);
        this.startTime = now;
        this.updateStatusBar();
    }

    private handleWindowState(state: vscode.WindowState) {
        const now = Date.now();
        this.isTracking = state.focused;
        if (!state.focused) {
            this.updateCurrentTime(now);
            this.startTime = null;
        } else if (vscode.window.activeTextEditor) {
            this.currentFile = vscode.window.activeTextEditor.document.uri.toString();
            this.currentProject = this.getProject(vscode.window.activeTextEditor);
            this.startTime = now;
        }
        this.updateStatusBar();
    }

    private updateCurrentTime(now: number = Date.now()) {
        if (!this.startTime || !this.currentFile || !this.isTracking) return;
        const duration = now - this.startTime;
        this.updateTime(this.currentProject, this.currentFile, duration);
        this.startTime = now;
        this.updateStatusBar();
        this.updateLiveOutput();
    }

    private getProject(editor: vscode.TextEditor): string {
        const uri = editor.document.uri;
        const workspaceFolder = vscode.workspace.getWorkspaceFolder(uri);
        return workspaceFolder ? workspaceFolder.uri.fsPath : 'No Workspace';
    }

    private updateTime(project: string | null, file: string | null, durationMs: number) {
        if (!project || !file) return;
        if (!this.timeData[project]) this.timeData[project] = {};
        if (!this.timeData[project][file]) this.timeData[project][file] = 0;
        this.timeData[project][file] += durationMs / 1000;
        this.save();
    }

    private save() {
        this.context.globalState.update('timeData', this.timeData);
    }

    private updateStatusBar() {
        let text = '$(clock) TimeTracker: ';
        if (this.currentProject) {
            const projName = this.currentProject.split('/').pop() || this.currentProject;
            const projTotal = this.getProjectTotalTime();
            text += `${projName} | ${Math.round(projTotal / 60)}m`;
        } else {
            text += 'Idle';
        }
        if (!this.isTracking) text += ' (paused)';
        this.statusBarItem.text = text;
        this.statusBarItem.show();
    }

    private getProjectTotalTime(project?: string): number {
        const p = project || this.currentProject;
        if (!p || !this.timeData[p]) return 0;
        return Object.values(this.timeData[p]).reduce((sum, secs) => sum + secs, 0);
    }

    toggleTracking() {
        this.isTracking = !this.isTracking;
        if (this.isTracking && vscode.window.activeTextEditor) {
            this.currentFile = vscode.window.activeTextEditor.document.uri.toString();
            this.currentProject = this.getProject(vscode.window.activeTextEditor);
            this.startTime = Date.now();
        } else {
            this.updateCurrentTime();
            this.startTime = null;
        }
        this.updateStatusBar();
    }

    showReport() {
        this.updateCurrentTime();
        let report = 'Time Tracking Report\n===================\n\n';
        let grandTotal = 0;
        for (const [project, files] of Object.entries(this.timeData)) {
            report += `Project: ${project}\n`;
            let projectTotal = 0;
            for (const [file, seconds] of Object.entries(files)) {
                const minutes = Math.round(seconds / 60);
                report += `  File: ${file.split('/').pop()} - ${minutes} minutes\n`;
                projectTotal += seconds;
            }
            const projMin = Math.round(projectTotal / 60);
            report += `  Project Total: ${projMin} minutes\n\n`;
            grandTotal += projectTotal;
        }
        const totalMin = Math.round(grandTotal / 60);
        report += `Grand Total: ${totalMin} minutes\n`;
        this.outputChannel.clear();
        this.outputChannel.appendLine(report);
        this.outputChannel.show();
        vscode.window.showInformationMessage(`Time Tracker Report generated. Total: ${totalMin} minutes.`);
    }

    private updateLiveOutput() {
        if (!this.currentProject) return;
        const projTotal = this.getProjectTotalTime();
        const liveInfo = `[LIVE] Active Project: ${this.currentProject.split('/').pop()} | Total: ${Math.round(projTotal / 60)}m | Tracking: ${this.isTracking ? 'ON' : 'OFF'} | Last update: ${new Date().toLocaleTimeString()}\n`;
        this.outputChannel.appendLine(liveInfo);
    }

    showDashboard() {
        this.updateCurrentTime();
        const panel = vscode.window.createWebviewPanel(
            'timeTrackerDashboard',
            'Time Tracker Stats Dashboard',
            vscode.ViewColumn.One,
            { enableScripts: true }
        );
        panel.webview.html = this.getDashboardHtml();
    }

    private getDashboardHtml(): string {
        let html = `<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script>
    <style>
        body { font-family: var(--vscode-font-family); padding: 20px; color: var(--vscode-foreground); background: var(--vscode-editor-background); }
        table { width: 100%; border-collapse: collapse; margin: 20px 0; color: var(--vscode-foreground); }
        th, td { border: 1px solid var(--vscode-editor-foreground); padding: 8px; text-align: left; }
        th { background: var(--vscode-editor-background); color: var(--vscode-editor-foreground); }
        .project { font-weight: bold; background: var(--vscode-editor-background); color: var(--vscode-editor-foreground); }
        h1, h2 { color: var(--vscode-editor-foreground); }
        .chart-container { margin: 20px 0; background: var(--vscode-editor-background); padding: 10px; border: 1px solid var(--vscode-editor-foreground); }
    </style>
</head>
<body>
    <h1>Time Tracker Stats Dashboard</h1>
    <p>Project-wise stats with charts (heatmap, pie, bar, line).</p>`;
        const data = this.timeData;
        let grandTotal = 0;
        const projectTotals = [];
        const fileTimes = [];
        for (const [project, files] of Object.entries(data)) {
            const projTotal = Object.values(files).reduce((sum, s) => sum + s, 0);
            grandTotal += projTotal;
            const projName = project.split('/').pop() || project;
            projectTotals.push({name: projName, total: Math.round(projTotal / 60)});
            html += '<h2 class="project">Project: ' + projName + ' (Total: ' + Math.round(projTotal / 60) + ' minutes)</h2><table><tr><th>File</th><th>Time (minutes)</th></tr>';
            for (const [file, seconds] of Object.entries(files)) {
                const min = Math.round(seconds / 60);
                fileTimes.push({file: file.split('/').pop(), min});
                html += '<tr><td>' + file.split('/').pop() + '</td><td>' + min + '</td></tr>';
            }
            html += '</table>';
        }
        html += '<h2>Grand Total: ' + Math.round(grandTotal / 60) + ' minutes</h2>';
        html += `
            <div class="chart-container">
                <h2>Project-wise Pie Chart</h2>
                <canvas id="pieChart" width="400" height="300"></canvas>
            </div>
            <div class="chart-container">
                <h2>File Time Bar Chart</h2>
                <canvas id="barChart" width="600" height="300"></canvas>
            </div>
            <div class="chart-container">
                <h2>Daily Heatmap (mock)</h2>
                <canvas id="heatmapChart" width="400" height="200"></canvas>
            </div>
            <div class="chart-container">
                <h2>Activity Timeline (mock line)</h2>
                <canvas id="lineChart" width="600" height="300"></canvas>
            </div>
            <script>
                window.onload = function() {
                    if (typeof Chart === 'undefined') {
                        console.error('Chart.js not loaded');
                        return;
                    }
                    // Pie
                    new Chart(document.getElementById('pieChart').getContext('2d'), { 
                        type: 'pie', 
                        data: { 
                            labels: ${JSON.stringify(projectTotals.map(p => p.name))}, 
                            datasets: [{ data: ${JSON.stringify(projectTotals.map(p => p.total))}, backgroundColor: ['#007acc', '#4caf50', '#ff9800', '#f44336'] }] 
                        }, 
                        options: { responsive: true, plugins: { legend: { position: 'top' } } } 
                    });
                    // Bar
                    new Chart(document.getElementById('barChart').getContext('2d'), { 
                        type: 'bar', 
                        data: { 
                            labels: ${JSON.stringify(fileTimes.map(f => f.file))}, 
                            datasets: [{ label: 'Minutes', data: ${JSON.stringify(fileTimes.map(f => f.min))}, backgroundColor: '#007acc' }] 
                        }, 
                        options: { responsive: true, scales: { y: { beginAtZero: true } } } 
                    });
                    // Heatmap
                    const ctxHeat = document.getElementById('heatmapChart').getContext('2d');
                    ctxHeat.fillStyle = '#007acc';
                    for (let i = 0; i < 7; i++) {
                        for (let j = 0; j < 5; j++) {
                            ctxHeat.fillStyle = 'rgba(0, 122, 204, ' + ((i + j) / 10) + ')';
                            ctxHeat.fillRect(i * 50, j * 30, 40, 20);
                        }
                    }
                    ctxHeat.fillStyle = '#000';
                    ctxHeat.fillText('Daily Heatmap (mock hours)', 10, 190);
                    // Line
                    new Chart(document.getElementById('lineChart').getContext('2d'), { 
                        type: 'line', 
                        data: { 
                            labels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], 
                            datasets: [{ label: 'Activity (min)', data: [120, 150, 80, 200, 90, 60, 110], borderColor: '#007acc', tension: 0.1 }] 
                        }, 
                        options: { responsive: true, scales: { y: { beginAtZero: true } } } 
                    });
                };
            </script>
            </body></html>
        `;
        return html;
    }

    getTimeData() {
        return this.timeData;
    }

    getCurrentProject() {
        return this.currentProject;
    }

    exportCsv() {
        this.updateCurrentTime();
        this.save();
        const saveUri = vscode.Uri.file(path.join(vscode.workspace.rootPath || vscode.env.appRoot, 'time-report.csv'));
        vscode.window.showSaveDialog({ defaultUri: saveUri, filters: { 'CSV': ['csv'] } }).then(uri => {
            if (!uri) return;
            let csv = 'Project,File,Time (minutes)\n';
            for (const [project, files] of Object.entries(this.timeData)) {
                for (const [file, seconds] of Object.entries(files)) {
                    const min = Math.round(seconds / 60);
                    csv += `"${project}","${file}",${min}\n`;
                }
            }
            fs.writeFileSync(uri.fsPath, csv);
            vscode.window.showInformationMessage('Time report exported to CSV.');
        });
    }

    dispose() {
        this.updateCurrentTime();
        this.save();
        if (this.timer) clearInterval(this.timer);
        if (this.saveTimer) clearInterval(this.saveTimer);
        this.disposables.forEach(d => d.dispose());
    }
}

class ReportTreeProvider implements vscode.TreeDataProvider<ReportItem>, vscode.Disposable {
    private _onDidChangeTreeData: vscode.EventEmitter<ReportItem | undefined | null | void> = new vscode.EventEmitter<ReportItem | undefined | null | void>();
    readonly onDidChangeTreeData: vscode.Event<ReportItem | undefined | null | void> = this._onDidChangeTreeData.event;
    private tracker: TimeTracker;

    constructor(tracker: TimeTracker) {
        this.tracker = tracker;
    }

    refresh(): void {
        this._onDidChangeTreeData.fire();
    }

    expandAll(treeView: vscode.TreeView<ReportItem>): void {
        this.refresh();
        setTimeout(async () => {
            const roots = await this.getChildren();
            for (const root of roots) {
                await treeView.reveal(root, { expand: true });
                const children = await this.getChildren(root);
                for (const child of children) {
                    await treeView.reveal(child, { expand: true });
                }
            }
        }, 100);
    }

    collapseAll(_treeView: vscode.TreeView<ReportItem>): void {
        this.refresh();
        vscode.window.showInformationMessage('Collapsed all in Time Reports view (use tree controls).');
    }

    getTreeItem(element: ReportItem): vscode.TreeItem {
        return element;
    }

    getChildren(element?: ReportItem): Thenable<ReportItem[]> {
        const data = this.tracker.getTimeData();
        const currentProj = this.tracker.getCurrentProject();
        const items: ReportItem[] = [];

        if (!element) {
            items.push(new ReportItem('Active Project Report', vscode.TreeItemCollapsibleState.Expanded));
            items.push(new ReportItem('All Projects Reports', vscode.TreeItemCollapsibleState.Collapsed));
            return Promise.resolve(items);
        }

        if (element.label === 'Active Project Report') {
            if (currentProj && data[currentProj]) {
                const projTotal = Object.values(data[currentProj]).reduce((sum, s) => sum + s, 0);
                items.push(new ReportItem(`Project: ${currentProj.split('/').pop()} (Total: ${Math.round(projTotal/60)}m)`, vscode.TreeItemCollapsibleState.None));
                for (const [file, secs] of Object.entries(data[currentProj])) {
                    const min = Math.round(secs / 60);
                    items.push(new ReportItem(`  File: ${file.split('/').pop()} - ${min}m`, vscode.TreeItemCollapsibleState.None));
                }
            } else {
                items.push(new ReportItem('No active project', vscode.TreeItemCollapsibleState.None));
            }
        } else if (element.label === 'All Projects Reports') {
            for (const [proj, files] of Object.entries(data)) {
                const projTotal = Object.values(files).reduce((sum, s) => sum + s, 0);
                const projItem = new ReportItem(`Project: ${proj.split('/').pop()} (Total: ${Math.round(projTotal/60)}m)`, vscode.TreeItemCollapsibleState.Collapsed);
                items.push(projItem);
                for (const [file, secs] of Object.entries(files)) {
                    const min = Math.round(secs / 60);
                    items.push(new ReportItem(`  File: ${file.split('/').pop()} - ${min}m`, vscode.TreeItemCollapsibleState.None));
                }
            }
        }
        return Promise.resolve(items);
    }

    dispose() {}
}

class ReportItem extends vscode.TreeItem {
    constructor(label: string, collapsible: vscode.TreeItemCollapsibleState) {
        super(label, collapsible);
        this.tooltip = label;
    }
}

export function deactivate() {}
