import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';

let timeTracker: TimeTracker | undefined;

export function activate(context: vscode.ExtensionContext) {
    timeTracker = new TimeTracker(context);
    timeTracker.start();

    const activeReportProvider = new ReportTreeProvider(timeTracker, 'active');
    const allReportProvider = new ReportTreeProvider(timeTracker, 'all');
    const languageReportProvider = new LanguageReportProvider(timeTracker);
    const activeTreeView = vscode.window.createTreeView('timeTracker.activeReportView', { treeDataProvider: activeReportProvider });
    const allTreeView = vscode.window.createTreeView('timeTracker.allProjectsView', { treeDataProvider: allReportProvider });
    const languageTreeView = vscode.window.createTreeView('timeTracker.languageReportView', { treeDataProvider: languageReportProvider });
    context.subscriptions.push(activeTreeView, allTreeView, languageTreeView);

    vscode.commands.executeCommand('setContext', 'timeTracker.useFileTreeView', false);

    context.subscriptions.push(
        vscode.commands.registerCommand('timeTracker.showReport', () => timeTracker?.showReport()),
        vscode.commands.registerCommand('timeTracker.toggleTracking', () => timeTracker?.toggleTracking()),
        vscode.commands.registerCommand('timeTracker.refreshReport', () => {
            activeReportProvider.refresh();
            allReportProvider.refresh();
            languageReportProvider.refresh();
        }),
        vscode.commands.registerCommand('timeTracker.showDashboard', () => timeTracker?.showDashboard()),
        vscode.commands.registerCommand('timeTracker.collapseAll', () => {
            activeReportProvider.collapseAll(activeTreeView);
            allReportProvider.collapseAll(allTreeView);
        }),
        vscode.commands.registerCommand('timeTracker.exportActiveProjectCsv', () => timeTracker?.exportCsv(timeTracker?.getCurrentProject() ?? undefined)),
        vscode.commands.registerCommand('timeTracker.exportAllProjectsCsv', () => timeTracker?.exportCsv()),
        vscode.commands.registerCommand('timeTracker.toggleFileView', () => {
            timeTracker?.toggleFileView();
            activeReportProvider.refresh();
            allReportProvider.refresh();
        }),
        vscode.commands.registerCommand('timeTracker.openProject', (item: ReportItem) => timeTracker?.openProject(item)),
        timeTracker,
        activeReportProvider,
        allReportProvider,
        languageReportProvider
    );
}

class TimeTracker implements vscode.Disposable {
    private currentProject: string | null = null;
    private currentFile: string | null = null;
    private startTime: number | null = null;
    private isTracking: boolean = true;
    private useFileTreeView: boolean = false;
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

    private getLanguageFromExtension(file: string): string {
        const clean = this.cleanFileName(file);
        const ext = path.extname(clean).toLowerCase().slice(1);
        const map: Record<string, string> = {js: 'javascript', ts: 'typescript', py: 'python', html: 'html', css: 'css', json: 'json', md: 'markdown', txt: 'plaintext'};
        return map[ext] || ext || 'unknown';
    }

    private getLanguageTotals(): {lang: string; minutes: number}[] {
        const langMap = new Map<string, number>();
        for (const files of Object.values(this.timeData)) {
            for (const [file, secs] of Object.entries(files)) {
                const lang = this.getLanguageFromExtension(file);
                langMap.set(lang, (langMap.get(lang) || 0) + secs);
            }
        }
        return Array.from(langMap, ([lang, secs]) => ({lang, minutes: Math.round(secs / 60)})).sort((a, b) => b.minutes - a.minutes);
    }

    private cleanFileName(file: string): string {
        try {
            return path.basename(vscode.Uri.parse(file).fsPath);
        } catch {
            return file.split('/').pop()?.split(/[?#]/)[0] || file;
        }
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
    <p>Project-wise stats with charts (heatmap, pie, bar, line, language pie).</p>`;
        const data = this.timeData;
        let grandTotal = 0;
        const projectTotals = [];
        const fileTimes = [];
        const languageTotals = this.getLanguageTotals();
        for (const [project, files] of Object.entries(data)) {
            const projTotal = Object.values(files).reduce((sum, s) => sum + s, 0);
            grandTotal += projTotal;
            const projName = project.split('/').pop() || project;
            projectTotals.push({name: projName, total: Math.round(projTotal / 60)});
            html += '<h2 class="project">Project: ' + projName + ' (Total: ' + Math.round(projTotal / 60) + ' minutes)</h2><table><tr><th>File</th><th>Time (minutes)</th></tr>';
            for (const [file, seconds] of Object.entries(files)) {
                const min = Math.round(seconds / 60);
                const cleanName = this.cleanFileName(file);
                fileTimes.push({file: cleanName, min});
                html += '<tr><td>' + cleanName + '</td><td>' + min + '</td></tr>';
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
                <h2>Time per Language Pie Chart</h2>
                <canvas id="langPieChart" width="400" height="300"></canvas>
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
                    // Language Pie
                    new Chart(document.getElementById('langPieChart').getContext('2d'), {
                        type: 'pie',
                        data: {
                            labels: ${JSON.stringify(languageTotals.map(l => l.lang))},
                            datasets: [{ data: ${JSON.stringify(languageTotals.map(l => l.minutes))}, backgroundColor: ['#007acc', '#4caf50', '#ff9800', '#f44336', '#9c27b0', '#795548'] }]
                        },
                        options: { responsive: true, plugins: { legend: { position: 'top' } } }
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

    getUseFileTreeView(): boolean {
        return this.useFileTreeView;
    }

    toggleFileView() {
        this.useFileTreeView = !this.useFileTreeView;
        vscode.commands.executeCommand('setContext', 'timeTracker.useFileTreeView', this.useFileTreeView);
    }

    openProject(item: ReportItem) {
        if (!item || !item.projectPath) {
            return;
        }
        if (item.projectPath === 'No Workspace') {
            vscode.window.showInformationMessage('This does not belong to a project.');
            return;
        }
        const uri = vscode.Uri.file(item.projectPath);
        vscode.commands.executeCommand('vscode.openFolder', uri, true);
    }

    exportCsv(project?: string) {
        this.updateCurrentTime();
        this.save();
        if (project && !this.timeData[project]) {
            vscode.window.showInformationMessage('No active project data to export.');
            return;
        }
        let defaultName = 'time-report.csv';
        if (project) {
            const projName = (project.split('/').pop() || 'no-project').replace(/[^a-zA-Z0-9\-_]/g, '_');
            defaultName = `time-report_${projName}.csv`;
        }
        const saveUri = vscode.Uri.file(path.join(vscode.workspace.rootPath || vscode.env.appRoot, defaultName));
        vscode.window.showSaveDialog({ defaultUri: saveUri, filters: { 'CSV': ['csv'] } }).then(uri => {
            if (!uri) return;
            let csv = 'Project,File,Time (minutes)\n';
            if (project && this.timeData[project]) {
                const files = this.timeData[project];
                for (const [file, seconds] of Object.entries(files)) {
                    const min = Math.round(seconds / 60);
                    csv += `"${project}","${file}",${min}\n`;
                }
            } else {
                for (const [projectKey, files] of Object.entries(this.timeData)) {
                    for (const [file, seconds] of Object.entries(files)) {
                        const min = Math.round(seconds / 60);
                        csv += `"${projectKey}","${file}",${min}\n`;
                    }
                }
            }
            fs.writeFileSync(uri.fsPath, csv);
            const message = `Time report exported to ${uri.fsPath}.`;
            vscode.window.showInformationMessage(message, 'Open CSV').then(selection => {
                if (selection === 'Open CSV') {
                    vscode.commands.executeCommand('vscode.open', uri);
                }
            });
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
    private mode: 'active' | 'all';

    constructor(tracker: TimeTracker, mode: 'active' | 'all') {
        this.tracker = tracker;
        this.mode = mode;
    }

    refresh(): void {
        this._onDidChangeTreeData.fire();
    }

    collapseAll(_treeView: vscode.TreeView<ReportItem>): void {
        this.refresh();
        vscode.window.showInformationMessage('Collapsed all in report views (use tree controls).');
    }

    getTreeItem(element: ReportItem): vscode.TreeItem {
        return element;
    }

    getChildren(element?: ReportItem): Thenable<ReportItem[]> {
        const data = this.tracker.getTimeData();
        const items: ReportItem[] = [];

        if (!element) {
            let projectsToShow: string[] = [];
            if (this.mode === 'active') {
                const currentProj = this.tracker.getCurrentProject();
                if (currentProj && data[currentProj]) {
                    projectsToShow = [currentProj];
                }
            } else {
                projectsToShow = Object.keys(data);
            }
            if (projectsToShow.length === 0) {
                const msg = this.mode === 'active' ? 'No active project' : 'No projects tracked yet';
                items.push(new ReportItem(msg, vscode.TreeItemCollapsibleState.None));
                return Promise.resolve(items);
            }
            for (const proj of projectsToShow) {
                const filesObj = data[proj];
                if (!filesObj) continue;
                const projTotal = Object.values(filesObj).reduce((sum, s) => sum + s, 0);
                const projName = proj.split('/').pop() || proj;
                const projLabel = `Project: ${projName} (Total: ${Math.round(projTotal / 60)}m)`;
                const collapsible = this.mode === 'active'
                    ? vscode.TreeItemCollapsibleState.Expanded
                    : vscode.TreeItemCollapsibleState.Collapsed;
                const projItem = new ReportItem(projLabel, collapsible, proj);
                if (this.mode === 'all') {
                    projItem.contextValue = 'projectItem';
                }
                items.push(projItem);
            }
            return Promise.resolve(items);
        } else if (element.projectPath && !element.isFolder) {
            const projectPath = element.projectPath;
            if (!data[projectPath]) {
                return Promise.resolve([]);
            }
            if (this.tracker.getUseFileTreeView()) {
                return Promise.resolve(this.buildFileTree(projectPath));
            } else {
                const fileItems: ReportItem[] = [];
                for (const [file, secs] of Object.entries(data[projectPath])) {
                    fileItems.push(this.createFileItem(file, secs, projectPath));
                }
                return Promise.resolve(fileItems);
            }
        } else if (element.projectPath && element.isFolder && element.relativePath !== undefined) {
            return Promise.resolve(this.buildFileTree(element.projectPath, element.relativePath));
        }
        return Promise.resolve([]);
    }

    private createFileItem(file: string, secs: number, projectPath: string): ReportItem {
        const min = Math.round(secs / 60);
        const fileUri = vscode.Uri.parse(file);
        const baseName = path.basename(fileUri.fsPath);
        const fileLabel = `${baseName} - (${min}m)`;
        return new ReportItem(
            fileLabel,
            vscode.TreeItemCollapsibleState.None,
            projectPath,
            fileUri,
            {
                command: 'vscode.open',
                title: 'Open File',
                arguments: [fileUri]
            } as vscode.Command
        );
    }

    private buildFileTree(projectPath: string, parentRel: string = ''): ReportItem[] {
        const filesObj = this.tracker.getTimeData()[projectPath];
        if (!filesObj) return [];
        const items: ReportItem[] = [];
        const prefix = parentRel ? parentRel + path.sep : '';
        const subItems = new Map<string, {isFile: boolean; fullFile?: string; secs?: number}>();
        for (const [fileStr, secs] of Object.entries(filesObj)) {
            const fileUri = vscode.Uri.parse(fileStr);
            const rel = path.relative(projectPath, fileUri.fsPath);
            if (!rel.startsWith(prefix)) continue;
            const tail = rel.substring(prefix.length);
            if (!tail) continue;
            const sepIdx = tail.indexOf(path.sep);
            if (sepIdx === -1) {
                subItems.set(tail, {isFile: true, fullFile: fileStr, secs});
            } else {
                const folder = tail.substring(0, sepIdx);
                if (!subItems.has(folder)) {
                    subItems.set(folder, {isFile: false});
                }
            }
        }
        for (const [name, info] of subItems) {
            if (info.isFile && info.fullFile !== undefined && info.secs !== undefined) {
                items.push(this.createFileItem(info.fullFile, info.secs, projectPath));
            } else {
                const relPath = parentRel ? `${parentRel}${path.sep}${name}` : name;
                const folderUri = vscode.Uri.file(path.join(projectPath, relPath));
                const folderItem = new ReportItem(
                    name,
                    vscode.TreeItemCollapsibleState.Collapsed,
                    projectPath,
                    folderUri,
                    undefined,
                    relPath,
                    true
                );
                items.push(folderItem);
            }
        }
        items.sort((a, b) => {
            const aFolder = a.isFolder ? 0 : 1;
            const bFolder = b.isFolder ? 0 : 1;
            if (aFolder !== bFolder) return aFolder - bFolder;
            return a.label!.toString().localeCompare(b.label!.toString());
        });
        return items;
    }

    dispose() {}
}

// New provider for Language Reports view: aggregates time by languageId (using VS Code's language detection via TextDocument)
// Langs as top-level collapsible items, files underneath (reuses file item style with icon/open).
class LanguageReportProvider implements vscode.TreeDataProvider<ReportItem>, vscode.Disposable {
    private _onDidChangeTreeData: vscode.EventEmitter<ReportItem | undefined | null | void> = new vscode.EventEmitter<ReportItem | undefined | null | void>();
    readonly onDidChangeTreeData: vscode.Event<ReportItem | undefined | null | void> = this._onDidChangeTreeData.event;
    private tracker: TimeTracker;

    constructor(tracker: TimeTracker) {
        this.tracker = tracker;
    }

    refresh(): void {
        this._onDidChangeTreeData.fire();
    }

    getTreeItem(element: ReportItem): vscode.TreeItem {
        return element;
    }

    getChildren(element?: ReportItem): Thenable<ReportItem[]> {
        if (!element) {
            // top: languages
            return this.getLanguageItems();
        } else if (element.id) {
            // under lang: files
            return this.getFilesForLang(element.id);
        }
        return Promise.resolve([]);
    }

    private async getLanguageItems(): Promise<ReportItem[]> {
        const langAgg = await this.aggregateByLanguage();
        const items: ReportItem[] = [];
        for (const [lang, {total}] of langAgg) {
            const min = Math.round(total / 60);
            const label = `Language: ${lang} (Total: ${min}m)`;
            const langItem = new ReportItem(label, vscode.TreeItemCollapsibleState.Collapsed);
            langItem.id = lang;  // use for child lookup
            items.push(langItem);
        }
        return items.sort((a, b) => a.label!.toString().localeCompare(b.label!.toString()));
    }

    private async getFilesForLang(lang: string): Promise<ReportItem[]> {
        const langAgg = await this.aggregateByLanguage();
        const files = langAgg.get(lang)?.files || [];
        const fileItems: ReportItem[] = [];
        for (const [file, secs] of files) {
            const min = Math.round(secs / 60);
            const fileUri = vscode.Uri.parse(file);
            const baseName = path.basename(fileUri.fsPath);
            const fileLabel = `${baseName} - (${min}m)`;
            fileItems.push(new ReportItem(
                fileLabel,
                vscode.TreeItemCollapsibleState.None,
                undefined,
                fileUri,
                {
                    command: 'vscode.open',
                    title: 'Open File',
                    arguments: [fileUri]
                } as vscode.Command
            ));
        }
        return fileItems;
    }

    private async aggregateByLanguage(): Promise<Map<string, {total: number; files: [string, number][]}>> {
        const data = this.tracker.getTimeData();
        const langMap = new Map<string, {total: number; files: [string, number][]}>();
        for (const filesObj of Object.values(data)) {
            for (const [file, secs] of Object.entries(filesObj)) {
                const lang = await this.getLanguageForFile(file);
                if (!langMap.has(lang)) {
                    langMap.set(lang, {total: 0, files: []});
                }
                const entry = langMap.get(lang)!;
                entry.total += secs;
                entry.files.push([file, secs]);
            }
        }
        return langMap;
    }

    private async getLanguageForFile(file: string): Promise<string> {
        const uri = vscode.Uri.parse(file);
        try {
            // Use VS Code's built-in language detection via document
            const doc = await vscode.workspace.openTextDocument(uri);
            console.log('Doc => ', { uri, doc });
            return doc.languageId || path.extname(uri.fsPath).slice(1) || 'unknown';
        } catch {
            // fallback to extension
            return path.extname(uri.fsPath).slice(1) || 'unknown';
        }
    }

    dispose() {}
}

class ReportItem extends vscode.TreeItem {
    public projectPath?: string;
    public relativePath?: string;
    public isFolder?: boolean;

    constructor(
        label: string,
        collapsible: vscode.TreeItemCollapsibleState,
        projectPath?: string,
        resourceUri?: vscode.Uri,
        command?: vscode.Command,
        relativePath?: string,
        isFolder?: boolean
    ) {
        super(label, collapsible);
        this.tooltip = label;
        this.projectPath = projectPath;
        if (resourceUri) {
            this.resourceUri = resourceUri;
        }
        if (command) {
            this.command = command;
        }
        this.relativePath = relativePath;
        this.isFolder = isFolder;
    }
}

export function deactivate() {}
