package client

// Format identifies the representation returned by a job source.
type Format string

const (
	JSON Format = "json"
	RSS  Format = "rss"
	Atom Format = "atom"
)

// Source describes a job feed or an employer's public job board.
type Source struct {
	ID             string
	Name           string
	Format         Format
	RequiresBoard  bool
	SupportsDetail bool
}

type endpoint struct {
	listURL   string
	detailURL string
	source    Source
}

var endpoints = []endpoint{
	{source: Source{ID: "jsearch", Name: "JSearch", Format: JSON}, listURL: "https://api.openwebninja.com/jsearch/search-v2?query=lowongan+kerja+di+Indonesia&country=id&num_pages=3"},
	{source: Source{ID: "fungsi-id", Name: "Fungsi.id", Format: JSON}, listURL: "https://api.fungsi.id/mcp"},
	{
		source:  Source{ID: "jobicy", Name: "Jobicy", Format: JSON},
		listURL: "https://jobicy.com/api/jobs",
	},
	{
		source:  Source{ID: "remotive", Name: "Remotive", Format: JSON},
		listURL: "https://remotive.com/api/remote-jobs",
	},
	{
		source:  Source{ID: "himalayas", Name: "Himalayas", Format: JSON},
		listURL: "https://himalayas.app/jobs/api/search",
	},
	{
		source:  Source{ID: "arbeitnow", Name: "Arbeitnow", Format: JSON},
		listURL: "https://www.arbeitnow.com/api/job-board-api",
	},
	{
		source:  Source{ID: "remote-ok", Name: "Remote OK", Format: JSON},
		listURL: "https://remoteok.com/api",
	},
	{
		source:  Source{ID: "we-work-remotely", Name: "We Work Remotely", Format: RSS},
		listURL: "https://weworkremotely.com/remote-jobs.rss",
	},
	{
		source:  Source{ID: "python-jobs", Name: "Python.org Jobs", Format: RSS},
		listURL: "https://www.python.org/jobs/feed/rss/",
	},
	{
		source:    Source{ID: "hacker-news", Name: "Hacker News", Format: JSON, SupportsDetail: true},
		listURL:   "https://hacker-news.firebaseio.com/v0/jobstories.json",
		detailURL: "https://hacker-news.firebaseio.com/v0/item/{job}.json",
	},
	{
		source:    Source{ID: "greenhouse", Name: "Greenhouse", Format: JSON, RequiresBoard: true, SupportsDetail: true},
		listURL:   "https://boards-api.greenhouse.io/v1/boards/{board}/jobs?content=true",
		detailURL: "https://boards-api.greenhouse.io/v1/boards/{board}/jobs/{job}?pay_transparency=true",
	},
	{
		source:    Source{ID: "lever", Name: "Lever", Format: JSON, RequiresBoard: true, SupportsDetail: true},
		listURL:   "https://api.lever.co/v0/postings/{board}?mode=json",
		detailURL: "https://api.lever.co/v0/postings/{board}/{job}",
	},
	{
		source:  Source{ID: "ashby", Name: "Ashby", Format: JSON, RequiresBoard: true},
		listURL: "https://api.ashbyhq.com/posting-api/job-board/{board}?includeCompensation=true",
	},
	{
		source:    Source{ID: "smartrecruiters", Name: "SmartRecruiters", Format: JSON, RequiresBoard: true, SupportsDetail: true},
		listURL:   "https://api.smartrecruiters.com/v1/companies/{board}/postings",
		detailURL: "https://api.smartrecruiters.com/v1/companies/{board}/postings/{job}",
	},
	{
		source:  Source{ID: "recruitee", Name: "Recruitee", Format: JSON, RequiresBoard: true},
		listURL: "https://{board}.recruitee.com/api/offers/",
	},
	{
		source:  Source{ID: "workable", Name: "Workable", Format: JSON, RequiresBoard: true},
		listURL: "https://apply.workable.com/api/v1/widget/accounts/{board}?details=true",
	},
	{
		source:  Source{ID: "tokyodev", Name: "TokyoDev", Format: Atom},
		listURL: "https://www.tokyodev.com/jobs/atom.xml",
	},
	{
		source:  Source{ID: "germantechjobs", Name: "GermanTechJobs", Format: RSS},
		listURL: "https://germantechjobs.de/rss",
	},
	{
		source:  Source{ID: "swissdevjobs", Name: "SwissDevJobs", Format: RSS},
		listURL: "https://swissdevjobs.ch/rss",
	},
	{
		source:  Source{ID: "working-nomads", Name: "Working Nomads", Format: JSON},
		listURL: "https://www.workingnomads.com/api/exposed_jobs/",
	},
	{
		source:  Source{ID: "awesome-jobs-vietnam", Name: "Awesome Jobs Vietnam", Format: JSON},
		listURL: "https://api.github.com/repos/awesome-jobs/vietnam/issues?state=open&per_page=30",
	},
	{
		source:  Source{ID: "taiwan-frontend-jobs", Name: "Taiwan Front-End Community", Format: JSON},
		listURL: "https://api.github.com/repos/f2etw/jobs/issues?state=open&per_page=30",
	},
	{
		source:  Source{ID: "jooble", Name: "Jooble Indonesia", Format: JSON},
		listURL: "https://id.jooble.org/api/",
	},
}

// Sources lists the available job sources in research report order.
func Sources() []Source {
	sources := make([]Source, 0, len(endpoints))
	for _, endpoint := range endpoints {
		sources = append(sources, endpoint.source)
	}
	return sources
}
