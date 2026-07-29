from scripts.lifecyclelib import create_package_plan

def preview(project, package):
    return create_package_plan('install', project, package)
